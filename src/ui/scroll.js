import { state } from '../state.js';

export function scrollToBottom() {
    const c = document.getElementById('scp-messages');
    if (!c) return;
    state.userScrolledUp = false;
    
    // Делаем несколько попыток скролла, если окно еще не отрендерилось (например, при загрузке страницы)
    const tryScroll = (attempts = 0) => {
        if (c.offsetHeight > 0) {
            c.scrollTop = c.scrollHeight;
        } else if (attempts < 5) {
            setTimeout(() => tryScroll(attempts + 1), 50);
        }
    };
    tryScroll();
}

export function saveScrollPosition() {
    const c = document.getElementById('scp-messages');
    // Сохраняем позицию ТОЛЬКО если окно сейчас открыто и отрендерено
    if (c && c.offsetHeight > 0) {
        state.savedScrollTop = c.scrollTop;
    }
}

export function restoreScrollPosition() {
    const c = document.getElementById('scp-messages');
    if (!c) return;
    
    const tryRestore = (attempts = 0) => {
        if (c.offsetHeight > 0) {
            if (state.userScrolledUp && state.savedScrollTop !== undefined) {
                c.scrollTop = state.savedScrollTop;
            } else {
                c.scrollTop = c.scrollHeight;
            }
        } else if (attempts < 5) {
            setTimeout(() => tryRestore(attempts + 1), 50);
        }
    };
    tryRestore();
}

export function smartScrollToBottom() {
    if (state.userScrolledUp) return;
    const c = document.getElementById('scp-messages');
    if (c) c.scrollTop = c.scrollHeight;
}
