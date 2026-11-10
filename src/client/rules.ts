// The Rules window (views/partials/rules.ejs): open it from the Rules button,
// close it with ✕, Esc or a click outside. During a game, your role is marked.

import type { Role } from '../domains/game/game.events.ts';

export const setupRules = (getMyRole: () => Role | null = () => null) => {
    const dialog = document.querySelector<HTMLDialogElement>('#rules');
    const openButton = document.querySelector('#rules-open');
    const closeButton = document.querySelector('#rules-close');
    if (!dialog || !openButton || !closeButton) {
        return; // the page has no rules window
    }

    openButton.addEventListener('click', () => {
        // mark your own role (if you have one right now)
        const myRole = getMyRole();
        for (const role of dialog.querySelectorAll<HTMLElement>(
            '.rules-role'
        )) {
            role.classList.toggle('mine', role.dataset.role === myRole);
        }
        dialog.showModal(); // on top of everything, Esc closes it
    });

    closeButton.addEventListener('click', () => dialog.close());

    // a click on the dark area around the window (the dialog itself, not its content)
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog) {
            dialog.close();
        }
    });
};
