/**
 * Developed by Hutz Media Ltd. <info@hutzmedia.com>
 * Copyright 2026-11-17
 * See README.md
 */

import IManager from "./IManager";

let BASE = null;

async function api(method, path, { json, headers = {}, label, raw = false } = {}) {
    const response = await fetch(BASE + path, {
        method,
        headers: { ...(json ? { 'content-type': 'application/json' } : {}), ...headers },
        body: json ? JSON.stringify(json) : undefined,
    });
    if (raw) return { response, };
    const text = await response.text();
    let body = text;
    try { body = text ? JSON.parse(text) : null; } catch { /* leave as text */ }
    return { response, body };
}

class NightplayerManager extends IManager {
    async init(settings) {
        this._settings = settings;
        BASE = settings.manager.host;
    }

    assertReady() {
        if (!this._settings.manager.host) {
            throw new Error('Manager host setting not configured.');
        }
    }

    async download(video) {
        this.assertReady();

        if (video.ytdlpComplete !== -1) {
            throw new Error('Video is already downloading.');
        }

        video.ytdlpProgress = -1;
        video.ytdlpSpeed = 0;

        // send POST to API to start download
        const url = video.url;
        console.log(`Downloading ${url}`)
        const { response, body } = await api('POST', '/api/download', { json: { url, } });
        if (!response.ok) {
            console.error(response);
            throw new Error(`${response.status} API error`);
        }

        const managerVideo = body;
        const uuid = managerVideo.uuid;

        console.log(`Download started uuid=${uuid}`);
        console.log(managerVideo);

        // update and save
        video.ytdlpUuid = uuid;
        video.ytdlpComplete = 0;
        await video.save();

        // start update progress by listening to stream
        video.updateDownloadProgress(this._settings, managerVideo);
    }

    async info(video) {
        this.assertReady();

        const uuid = video.ytdlpUuid;
        console.log(`Getting video information ${uuid}`);

        const { response, body } = await api('GET', `/api/videos/${uuid}`);
        if (!response.ok) {
            console.error(response);
            throw new Error(`${response.status} API error`);
        }
        const managerVideo = body;
        if (!managerVideo) {
            throw new Error('API response empty.');
        }

        return managerVideo;
    }

    /**
     * Follow one video. All callers share a single /api/events connection (it carries every
     * active download); each only receives the events for its own video. Return false from
     * onEvent to stop following. The promise resolves when you stop, or when the server closes
     * the stream (it does so once nothing is downloading any more), and rejects if the
     * connection fails. A later call opens a new connection if the previous one has closed.
     */
    async eventStream(managerVideo, onEvent) {
        this.assertReady();
        if (managerVideo.status !== 'queued' && managerVideo.status !== 'downloading') {
            console.log('Video is not downloading, no events to follow.');
            return; // not active, so it would not be streamed
        }

        return new Promise((resolve, reject) => {
            this._listeners ??= new Map(); // uuid -> Set<{ onEvent, resolve, reject }>
            let set = this._listeners.get(managerVideo.uuid);
            if (!set) this._listeners.set(managerVideo.uuid, set = new Set());
            set.add({ onEvent, resolve, reject });
            this._ensureStream();
        });
    }

    _ensureStream() {
        if (this._streaming) return; // already connected; the new listener just joins it
        this._streaming = true;
        this._pump()
            .then(() => this._finishListeners())
            .catch((err) => this._finishListeners(err))
            .finally(() => { this._streaming = false; });
    }

    /** Resolve (or reject, with err) every waiting listener and forget them. */
    _finishListeners(err) {
        const all = [...(this._listeners?.values() ?? [])].flatMap((set) => [...set]);
        this._listeners?.clear();
        for (const l of all) err ? l.reject(err) : l.resolve();
    }

    _listenerCount() {
        let n = 0;
        for (const set of this._listeners.values()) n += set.size;
        return n;
    }

    /** Hand one event to the listeners of its video; drop those that return false. */
    _dispatch(ev, payload) {
        const set = this._listeners.get(payload.uuid);
        if (!set) return; // another video nobody follows, or the final `idle`
        for (const l of [...set]) {
            let keep;
            try { keep = l.onEvent(ev, payload); } catch (err) { console.error(err); keep = false; }
            if (keep === false) {
                set.delete(l);
                l.resolve();
            }
        }
        if (set.size === 0) this._listeners.delete(payload.uuid);
    }

    /** The one connection to /api/events; returns when it ends or nobody is listening. */
    async _pump() {
        const { response } = await api('GET', '/api/events', { raw: true, headers: { accept: 'text/event-stream' } });
        if (!response.ok) throw new Error(`${response.status} API error`);

        const reader = response.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (; ;) {
            const { value, done } = await reader.read();
            if (done) return;
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf('\n\n')) !== -1) {
                const block = buf.slice(0, i);
                buf = buf.slice(i + 2);
                const ev = /^event: (.+)$/m.exec(block)?.[1];
                const data = /^data: (.+)$/m.exec(block)?.[1];
                if (!ev || !data) continue;
                this._dispatch(ev, JSON.parse(data));
                if (this._listenerCount() === 0) { await reader.cancel(); return; } // nobody left: disconnect
            }
        }
    }

    async delete(video) {
        this.assertReady();

        const uuid = video.ytdlpUuid;
        console.log(`Deleting video uuid=${uuid}`);

        const { response, body } = await api('DELETE', `/api/videos/${uuid}`);
        if (response.ok && body?.deleted === true) {
            console.log('Deleted.');
        } else {
            throw new Error('Error deleting video');
        }
    }

};

export default NightplayerManager;