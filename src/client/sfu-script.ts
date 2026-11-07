/**
 * @todo rafactor in progress
 * app currently also uses original Peerjs signalling and p2p connection
 */

import type { Socket } from 'socket.io-client';
import io from 'socket.io-client';

import type {
    ClientToServerEvents,
    ProducerInfo,
    ServerToClientEvents,
} from '../domains/room-v2/room.events.ts';
import * as mediasoupClient from 'mediasoup-client';
import type {
    RtpCapabilities,
    DtlsParameters,
    IceCandidate,
    IceParameters,
    Producer,
    Consumer,
    Transport,
} from 'mediasoup-client/types';

const videoGrid = document.getElementById('video-grid');
if (!videoGrid) {
    throw Error('No video grid found');
}

const myVideoEl = document.createElement('video');
myVideoEl.muted = true; // ensures that we do not hear ourselves
myVideoEl.playsInline = true;

let socket: Socket<ServerToClientEvents, ClientToServerEvents>;

let device: mediasoupClient.Device;

let stream: MediaStream;

let sendTransport: Transport;
let receiveTransport: Transport;

let videoProducer: Producer;
let audioProducer: Producer;

// producers we already consume (or are consuming), so a producer from both
// getProducers and a 'newProducer' event is only consumed once
const consumedProducerIds = new Set<string>();
// local consumers, by producer id
const consumers = new Map<string, Consumer>();
// one MediaStream per remote user (their audio + video tracks), by user id
const remoteStreams = new Map<string, MediaStream>();

const roomId = window.location.pathname.split('/').pop();
if (!roomId) {
    throw Error('No room id found');
}

const joinBtn = document.querySelector('#join-btn');
if (!joinBtn) {
    throw Error('JoinBtn element not found');
}

//client click to end call and stays in browser
const destroyPeerBtn = document.getElementById('destroyPeer');
if (!destroyPeerBtn) {
    throw Error('destroyPeerBtn element not found');
}

const buttons = document.querySelector('#buttons');
if (!buttons) {
    throw Error('No buttons element found');
}

const connect = async () => {
    joinBtn.classList.add('hidden');

    // first wait to connect to the socket server
    socket = io('/v2', {
        query: {
            roomId,
        },
    });

    buttons.classList.remove('hidden');

    // a user left the room: remove their video and our consumers of them
    socket.on('removeUserVideo', (socketId) => removeRemoteUser(socketId));

    try {
        // join the room, the server replies with the router's rtpCapabilities
        const rtpCapabilities = await socket.emitWithAck('joinRoom', roomId);
        await loadDevice(rtpCapabilities);

        // if device can produce video and audio, create transports and start producing
        if (device.canProduce('video') && device.canProduce('audio')) {
            const transports = await socket.emitWithAck(
                'createWebRtcTransports',
                roomId
            );
            await handleWebRtcTransportsCreated(transports);

            // users already here learn about our producers via 'newProducer';
            // we learn about theirs once, via getProducers. Listen first so nothing is missed
            socket.on('newProducer', consumeProducer);
            const producers = await socket.emitWithAck('getProducers', roomId);
            await Promise.all(producers.map(consumeProducer));
        }
    } catch (err) {
        console.error(err);
    }

    destroyPeerBtn.addEventListener('click', () => {
        // server's 'disconnect' handler removes us from the room and tells the others
        socket.disconnect();

        videoProducer.close();
        audioProducer.close();
        sendTransport.close();
        receiveTransport.close();
        consumers.forEach((consumer) => consumer.close());
        consumers.clear();
        consumedProducerIds.clear();
        remoteStreams.clear();
        // @todo more cleanup might be needed here

        //removing all videos for client who is leaving.
        const videoNodes = document.querySelectorAll('video');
        videoNodes.forEach((node) => {
            node.remove();
        });

        const joinBtn = document.querySelector('#join-btn');
        if (!joinBtn) {
            throw Error('JoinBtn element not found');
        }
        const joinBtnButton = joinBtn.querySelector('button');
        if (!joinBtnButton) {
            throw Error('Join button not found');
        }

        joinBtnButton.innerText = 'Re-join Call';

        joinBtn.classList.remove('hidden');
        buttons.classList.add('hidden');
    });
};

const setHeightOfVideos = () => {
    const canvas = document.getElementById('canvas');

    if (!canvas) {
        console.error('No video canvas element found');
        return;
    }

    const height = canvas.clientHeight;
    const videos = document.querySelectorAll('video');

    videos.forEach((video) => {
        if (videos.length <= 2) {
            video.style.height = height / 2 + 'px';
        } else if (videos.length > 2 && videos.length <= 6) {
            video.style.height = height / 3 + 'px';
        } else if (videos.length >= 7) {
            video.style.height = height / 4 + 'px';
        }
    });
};

const loadDevice = async (rtpCapabilities: RtpCapabilities) => {
    // create new mediasoup device
    device = new mediasoupClient.Device();

    await device.load({
        routerRtpCapabilities: rtpCapabilities,
    });
};

type TransportDataType = {
    id: string;
    iceParameters: IceParameters;
    iceCandidates: IceCandidate[];
    dtlsParameters: DtlsParameters;
};

const getAudioAndVideoTrack = async (): Promise<MediaStreamTrack[]> => {
    // getting stream
    stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
    });
    if (!stream) {
        throw Error('Stream undefined');
    }

    // video track
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
        throw Error('VideoTrack is not found');
    }

    // audio track
    const audioTrack = stream.getAudioTracks()[0];
    if (!audioTrack) {
        throw Error('AudioTrack is not found');
    }

    return [audioTrack, videoTrack];
};

const handleWebRtcTransportsCreated = async (transports: {
    sendTransportData: TransportDataType;
    receiveTransportData: TransportDataType;
}) => {
    try {
        /** SEND transport setup and listeners */
        sendTransport = device.createSendTransport(
            transports.sendTransportData
        );

        sendTransport.on('connect', async ({ dtlsParameters }, callback) => {
            await socket.emitWithAck('transportConnect', {
                roomId,
                transportId: sendTransport.id,
                dtlsParameters: dtlsParameters,
            });

            callback();
        });

        sendTransport.on('produce', async (parameters, callback) => {
            const { id } = await socket.emitWithAck('makeProducer', {
                roomId,
                parameters,
            });
            callback({ id });
        });

        /** RECEIVE transport setup and listeners */
        receiveTransport = device.createRecvTransport(
            transports.receiveTransportData
        );

        // fires on the first consume(), same handshake as the send transport
        receiveTransport.on('connect', async ({ dtlsParameters }, callback) => {
            await socket.emitWithAck('transportConnect', {
                roomId,
                transportId: receiveTransport.id,
                dtlsParameters: dtlsParameters,
            });

            callback();
        });

        const [audioTrack, videoTrack] = await getAudioAndVideoTrack();
        displayVideoStreamInVideoElement(myVideoEl, stream, socket.id);

        // audio producer
        audioProducer = await sendTransport.produce({
            track: audioTrack,
        });

        // video producer
        videoProducer = await sendTransport.produce({
            track: videoTrack,
        });
    } catch (err) {
        console.log(err);
    }
};

// consume another user's producer and show it in their video element
const consumeProducer = async (producer: ProducerInfo) => {
    if (
        producer.userId === socket.id ||
        consumedProducerIds.has(producer.producerId)
    ) {
        return;
    }
    consumedProducerIds.add(producer.producerId);

    try {
        // server creates a paused consumer on our receive transport
        const consumerData = await socket.emitWithAck('consume', {
            roomId,
            producerId: producer.producerId,
            rtpCapabilities: device.recvRtpCapabilities,
        });

        // create our side of it (the first one triggers the transport 'connect')
        const consumer = await receiveTransport.consume({
            ...consumerData,
            appData: { userId: producer.userId },
        });
        consumers.set(producer.producerId, consumer);

        // add the track to this user's stream, creating their video on the first track
        const existingStream = remoteStreams.get(producer.userId);
        if (existingStream) {
            existingStream.addTrack(consumer.track);
        } else {
            const stream = new MediaStream([consumer.track]);
            remoteStreams.set(producer.userId, stream);

            const video = document.createElement('video');
            video.playsInline = true;
            displayVideoStreamInVideoElement(video, stream, producer.userId);
        }

        // only now does the server start sending media
        await socket.emitWithAck('resumeConsumer', {
            roomId,
            consumerId: consumer.id,
        });
    } catch (err) {
        consumedProducerIds.delete(producer.producerId);
        console.error(err);
    }
};

// remove a user who left: their video element, local consumers and stream
const removeRemoteUser = (userId: string) => {
    removeVideoElement(userId);
    remoteStreams.delete(userId);

    for (const [producerId, consumer] of consumers) {
        if (consumer.appData.userId === userId) {
            consumer.close();
            consumers.delete(producerId);
            consumedProducerIds.delete(producerId);
        }
    }
};

const displayVideoStreamInVideoElement = (
    video: HTMLVideoElement,
    stream: MediaStream,
    videoId: string | undefined
) => {
    video.srcObject = stream;

    if (videoId) {
        video.id = videoId;
    }

    video.addEventListener('loadedmetadata', () => {
        video.play();
    });

    videoGrid.append(video);

    setHeightOfVideos();
};

function removeVideoElement(id: string) {
    const vidElement = document.getElementById(id);
    if (vidElement) {
        vidElement.remove();
        setHeightOfVideos();
    }
}

joinBtn.addEventListener('click', connect);

window.addEventListener('resize', setHeightOfVideos);
