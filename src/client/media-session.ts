// One call: the mediasoup device, our two transports, our producers, and our
// consumers of everyone else. Created on Join, thrown away on leave().

import { Device } from 'mediasoup-client';
import type { Consumer, Producer, Transport } from 'mediasoup-client/types';
import type { ProducerInfo } from '../domains/media/media.events.ts';
import { request, type RoomClientSocket } from './signaling.ts';
import type { VideoGrid } from './video-grid.ts';

type MediaSessionArgs = {
    socket: RoomClientSocket;
    roomId: string;
    nickname: string;
    playerId: string;
    grid: VideoGrid;
    // problems that don't end the call (e.g. no camera), shown to the user
    onWarning: (message: string) => void;
};

export type MediaSession = {
    join: () => Promise<void>;
    leave: () => void;
};

export const LOCAL_VIDEO_ID = 'local';

export const createMediaSession = ({
    socket,
    roomId,
    nickname,
    playerId,
    grid,
    onWarning,
}: MediaSessionArgs): MediaSession => {
    const device = new Device();

    let sendTransport: Transport | undefined;
    let receiveTransport: Transport | undefined;
    let localStream: MediaStream | undefined;
    const producers: Producer[] = [];

    // producers we already consume (or are consuming), so a producer from both
    // getProducers and a 'newProducer' event is only consumed once
    const consumedProducerIds = new Set<string>();
    // local consumers, by producer id
    const consumers = new Map<string, Consumer>();
    // one MediaStream per remote user (their audio + video tracks), by user id
    const remoteStreams = new Map<string, MediaStream>();

    let closed = false;

    /** 1. Transports: the server creates them, we create our copies. */
    const createTransports = async () => {
        const { sendTransportData, receiveTransportData } = await request(
            socket,
            'createWebRtcTransports',
            {}
        );

        // listeners go on right away, before anything can trigger them
        sendTransport = device.createSendTransport(sendTransportData);
        listenForConnect(sendTransport);

        // fires inside sendTransport.produce(), once per producer
        sendTransport.on('produce', (parameters, callback, errback) => {
            request(socket, 'makeProducer', parameters)
                .then(({ id }) => callback({ id }))
                .catch(errback);
        });

        receiveTransport = device.createRecvTransport(receiveTransportData);
        listenForConnect(receiveTransport);
    };

    // fires inside the first produce() / consume() on this transport
    const listenForConnect = (transport: Transport) => {
        transport.on('connect', ({ dtlsParameters }, callback, errback) => {
            request(socket, 'transportConnect', {
                transportId: transport.id,
                dtlsParameters,
            })
                .then(() => callback())
                .catch(errback);
        });
    };

    /** 2. Producing: our camera and mic. Optional - we can still watch without them. */
    const produceLocalMedia = async () => {
        if (!device.canProduce('audio') || !device.canProduce('video')) {
            onWarning(
                'This browser cannot send audio/video. You can still watch.'
            );
            return;
        }

        let audioTrack: MediaStreamTrack | undefined;
        let videoTrack: MediaStreamTrack | undefined;
        try {
            localStream = await navigator.mediaDevices.getUserMedia({
                audio: true,
                video: true,
            });
            audioTrack = localStream.getAudioTracks()[0];
            videoTrack = localStream.getVideoTracks()[0];
        } catch (err) {
            console.warn(err);
        }
        if (!localStream || !audioTrack || !videoTrack) {
            onWarning('No camera/microphone access. You can still watch.');
            return;
        }

        grid.addVideo(LOCAL_VIDEO_ID, localStream, {
            muted: true,
            label: `${nickname} (you)`,
        });

        // one after the other: the first one also connects the send transport
        producers.push(await sendTransport!.produce({ track: audioTrack }));
        producers.push(await sendTransport!.produce({ track: videoTrack }));
    };

    /** 3. Consuming: the server creates the consumer, we create our copy, then resume. */
    const consumeProducer = async (producer: ProducerInfo) => {
        if (
            closed ||
            producer.userId === socket.id ||
            consumedProducerIds.has(producer.producerId)
        ) {
            return;
        }
        consumedProducerIds.add(producer.producerId);

        try {
            const consumerData = await request(socket, 'consume', {
                producerId: producer.producerId,
                rtpCapabilities: device.recvRtpCapabilities,
            });

            // the first one also connects the receive transport
            const consumer = await receiveTransport!.consume({
                ...consumerData,
                appData: { userId: producer.userId },
            });

            // we left while waiting: don't keep anything
            if (closed) {
                consumer.close();
                return;
            }
            consumers.set(producer.producerId, consumer);

            showRemoteTrack(producer, consumer.track);

            // the server-side consumer is paused until now
            await request(socket, 'resumeConsumer', {
                consumerId: consumer.id,
            });
        } catch (err) {
            consumedProducerIds.delete(producer.producerId);
            console.error(err);
        }
    };

    // first track of a user creates their tile; the second joins the same stream
    const showRemoteTrack = (
        { userId, nickname }: ProducerInfo,
        track: MediaStreamTrack
    ) => {
        const existingStream = remoteStreams.get(userId);
        if (existingStream) {
            existingStream.addTrack(track);
            return;
        }

        const stream = new MediaStream([track]);
        remoteStreams.set(userId, stream);
        grid.addVideo(userId, stream, { label: nickname });
    };

    // a user left: remove their tile and our consumers of them
    const removeRemoteUser = (userId: string) => {
        grid.removeVideo(userId);
        remoteStreams.delete(userId);

        for (const [producerId, consumer] of consumers) {
            if (consumer.appData.userId === userId) {
                consumer.close();
                consumers.delete(producerId);
                consumedProducerIds.delete(producerId);
            }
        }
    };

    const join = async () => {
        socket.on('removeUserVideo', removeRemoteUser);

        // fails with a readable error if e.g. the nickname is taken
        const rtpCapabilities = await request(socket, 'joinRoom', {
            roomId,
            nickname,
            playerId,
        });
        await device.load({ routerRtpCapabilities: rtpCapabilities });

        await createTransports();
        await produceLocalMedia();

        // others learn about our producers via 'newProducer'; we learn about
        // theirs once, via getProducers. Listen first so nothing is missed
        socket.on('newProducer', consumeProducer);
        const existingProducers = await request(socket, 'getProducers', {});
        await Promise.all(existingProducers.map(consumeProducer));
    };

    const leave = () => {
        if (closed) {
            return;
        }
        closed = true;

        // the server's 'disconnect' handler removes us from the room and tells the others
        socket.off('removeUserVideo', removeRemoteUser);
        socket.off('newProducer', consumeProducer);
        socket.disconnect();

        // closing the transports also closes their producers and consumers
        sendTransport?.close();
        receiveTransport?.close();
        localStream?.getTracks().forEach((track) => track.stop()); // camera light off

        grid.removeAllVideos();
        producers.length = 0;
        consumers.clear();
        consumedProducerIds.clear();
        remoteStreams.clear();
    };

    return { join, leave };
};
