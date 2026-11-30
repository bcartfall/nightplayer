/**
 * Developed by Hutz Media Ltd. <info@hutzmedia.com>
 * Copyright 2023-04-02
 * See README.md
 */

import { getDatabase } from '../database/Database';
import TwitchAPI from '../models/TwitchAPI';
import { v4 as uuidv4 } from 'uuid';
import { getManager } from '../manager/Manager';

export const VIDEO_SCHEMA_VERSION = '2026-04-06';

export function isVideoUrl(url) {
    return url.includes('youtube.com') || url.includes('youtu.be') || url.includes('twitch.tv');
};

function parseStringTime(s) {
    var match = s.match(/(\d+h)?(\d+m)?(\d+s)?/);
    match = match.slice(1).map(function(x) {
        if (x != null) {
            return x.replace(/\D/, '');
        }
        return x;
    });

    var hours = (parseInt(match[0]) || 0);
    var minutes = (parseInt(match[1]) || 0);
    var seconds = (parseInt(match[2]) || 0);

    const totalSeconds = hours * 3600 + minutes * 60 + seconds;
    if (hours === 0 && minutes === 0 && seconds === 0) {
        // might be just ?t=5000, in such a case return the number
        return parseInt(s, 10);
    }
    return totalSeconds;
}

function youtube_parser(url){
    var regExp = /^.*((youtu.be\/)|(v\/)|(\/u\/\w\/)|(embed\/)|(watch\?))\??v?=?([^#&?]*).*/;
    var match = url.match(regExp);
    return (match&&match[7].length===11)? match[7] : false;
}

function twitch_parser(url) {
    const regex = /\/videos\/(\d+)/;
    const match = url.match(regex);

    if (match) {
      const videoId = match[1];
      return videoId;
    }
    return null;
}

function YTDurationToSeconds(duration) {
    var match = duration.match(/PT(\d+H)?(\d+M)?(\d+S)?/);

    match = match.slice(1).map(function(x) {
        if (x != null) {
            return x.replace(/\D/, '');
        }
        return x;
    });

    var hours = (parseInt(match[0]) || 0);
    var minutes = (parseInt(match[1]) || 0);
    var seconds = (parseInt(match[2]) || 0);

    return hours * 3600 + minutes * 60 + seconds;
}

class Video {
    constructor(props) {
        this.uuid = props.uuid ?? uuidv4();
        this.schemaVersion = props.schemaVersion ?? null;
        this.order = parseInt(props.order ?? -1, 10);
        this.url = props.url;

        // parse source
        if (this.url.includes('twitch.tv')) {
            this.source = 'twitch';
        } else {
            this.source = 'youtube';
        }

        // get t param
        const t = new URLSearchParams(new URL(this.url).search).get('t');

        this.position = props.position ?? (t ? parseStringTime(t) : 0);
        this.duration = props.duration ?? 0;
        this.volume = props.volume ?? 1;
        this.thumbnail = props.thumbnail ?? null;
        this.title = props.title ?? null;
        this.description = props.description ?? null;
        this.controls = props.controls ?? true;
        this.ytdlpUuid = props.ytdlpUuid ?? '';
        this.ytdlpComplete = props.ytdlpComplete ?? -1; // -1 not started, 0 false, 1 = true
        this.ytdlpProgress = 0; // don't save or serialize
        this.ytdlpSpeed = 0; // don't save or serialize

        this._originalAttributes = this.toObject();
    }

    toObject() {
        return {
            uuid: this.uuid,
            schemaVersion: this.schemaVersion,
            order: this.order,
            url: this.url,
            source: this.source,
            position: this.position,
            duration: this.duration,
            volume: this.volume,
            thumbnail: this.thumbnail,
            title: this.title,
            description: this.description,
            controls: this.controls,
            ytdlpUuid: this.ytdlpUuid,
            ytdlpComplete: this.ytdlpComplete,
        }
    }

    async save(force = false) {
        const obj = this.toObject();
        if (force || JSON.stringify(obj) !== JSON.stringify(this._originalAttributes)) {
            console.log('Saving video', this);
            this._originalAttributes = obj;
            await getDatabase().put('videos', this.uuid, obj);
        } else {
            console.log('Not saving video because no changes', this);
        }
    }

    async log(action, data = {}) {
        const obj = {
            uuid: uuidv4(),
            video_id: this.uuid,
            action,
            data,
            created_at: new Date(),
        };
        await getDatabase().put('logs', obj.uuid, obj);
    }

    equals(video) {
        if (!video) {
            return false;
        }
        return JSON.stringify(this.toObject()) === JSON.stringify(video.toObject());
    }

    getUrlAtTime() {
        if (this.source === "twitch") {
            const p = Math.floor(this.position);
            const hours = Math.floor(p / 3600).toString(),
                minutes = Math.floor((p / 60) % 60).toString(),
                seconds = (p % 60).toString();
            return `${this.url}?t=${hours}h${minutes}m${seconds}s`;
        }
        return this.url + (this.url.includes('?') ? '&' : '?') + 't=' + Math.round(this.position);
    }

    getThumbnailUrl() {
        if (!this.thumbnail) {
            return '';
        }

        return this.thumbnail.base64;
    }

    /**
     * Numeric Twitch video id (e.g. 2883771975), or null if not a Twitch video.
     */
    getTwitchId() {
        if (this.source !== 'twitch') {
            return null;
        }
        const id = twitch_parser(this.url);
        if (id) {
            return id;
        }
        // fallback: last path segment, e.g. twitch.tv/andy/video/123?filter=archives
        const last = this.url.split('?')[0].split('/').filter(Boolean).pop();
        return /^\d+$/.test(last ?? '') ? last : null;
    }

    getArchiveId() {
        if (this.source === 'youtube') {
            return 'youtube ' + youtube_parser(this.url);
        } else if (this.source === 'twitch') {
            return 'twitch ' + twitch_parser(this.url);
        }
        throw new Error('Unhandled source');
    }

    async getYtpUrl(settings) {
        console.log("Getting physical file manager");
        if (!settings.manager.host) {
            return;
        }
        if (this.ytdlpComplete !== 1) {
            console.error("Video is not done downloading.");
            return;
        }

        // get information about file
        let managerVideo;
        try {
            managerVideo = await getManager().info(this);
        } catch (e) {
            console.error(e);
            return;
        }
        
        return {
            stream: `${settings.manager.host}${managerVideo.links.stream}`, storyboard: `${settings.manager.host}${managerVideo.links.storyboard}`
        };
    }

    /**
     * Load data about video from youtube/twitch such as thumbnail, description, etc...
     */
    async loadRemoteData(settings) {
        let thumbnailUrl;
        if (this.source === 'youtube') {
            // youtube
            console.log('Getting youtube information.');
            if (!settings.youtube.apiKey) {
                throw new Error('Youtube Key has not been configured.');
            }

            const videoId = youtube_parser(this.url);
            if (!videoId) {
                throw new Error('Error parsing videoId from url');
            }

            const url = `https://youtube.googleapis.com/youtube/v3/videos?part=snippet%2CcontentDetails%2Cstatistics&id=${videoId}&key=${settings.youtube.apiKey}`;
            let response = await fetch(url);
            let json = await response.json();
            console.log('YouTube API Response', json);

            this.url = `https://www.youtube.com/watch?v=${json.items[0].id}`;
            this.title = json.items[0].snippet.title;
            this.description = json.items[0].snippet.description;
            thumbnailUrl = json.items?.[0]?.snippet?.thumbnails?.standard?.url;
            if (!thumbnailUrl) {
                // defer to default if standard not found
                thumbnailUrl = json.items?.[0]?.snippet?.thumbnails?.default?.url;
            }
            this.duration = YTDurationToSeconds(json.items[0].contentDetails.duration);
        } else if (this.source === 'twitch') {
            // twitch
            console.log('Getting twitch information.');
            const a = this.url.split("/");
            const b = a[a.length - 1].split("?");
            const videoId = b[0];

            const json = await TwitchAPI.get(`https://api.twitch.tv/helix/videos`, {id: videoId});
            console.log(json);
            console.log(json.data[0]);

            this.url = json.data[0].url;
            this.title = json.data[0].title;
            this.description = json.data[0].description;
            thumbnailUrl = json.data[0].thumbnail_url;

            // parse twitch duration // 1h22m28s
            this.duration = parseStringTime(json.data[0].duration);
            console.log(this);
        }

        this.thumbnail = await Video.fetchThumbnail(thumbnailUrl);
    }

    async updateDownloadProgress(settings, managerVideo) {
        const uuid = this.ytdlpUuid;
        console.log(`Updating download progress. uuid=${uuid}`);
        
        if (!settings || !settings.ytdlp) {
            console.log('Settings not loaded.', settings);
            return;
        }

        if (this.ytdlpUuid === '') {
            console.log('UUID not found.');
            this.ytdlpComplete = -1;
            this.ytdlpUuid = '';
            await this.save();
            return;
        }

        if (!managerVideo) {
            managerVideo = await getManager().info(this);
            console.log(managerVideo);
        }

        if (!managerVideo || managerVideo.status === 'finished') {
            // finished or not found
            console.log(`Finished or not found. uuid=${uuid}`);
            this.ytdlpComplete = 1;
            this.ytdlpProgress = 1.0;
            this.ytdlpStatus = 'complete';
            await this.save();
            return;
        }

        console.log(`Reading eventStreamm.`);

        await getManager().eventStream(managerVideo, (ev, v) => {
            if (ev === 'deleted') return false;
            
            this.ytdlpProgress = v.percent * 0.01;
            this.ytdlpSpeed = v.speed;
            this.ytdlpStatus = v.status;
            this.ytdlpEta = v.eta;

            return ev !== 'done';
          });

        console.log(`Stream completed. uuid=${uuid}`);

        this.ytdlpComplete = 1;
        this.ytdlpProgress = 1.0;
        this.ytdlpStatus = 'complete';
        await this.save();
    }

    static async fetchThumbnail(thumbnailUrl) {
        console.log(`Fetching thumbnail url=${thumbnailUrl}`);
        try {
            thumbnailUrl = thumbnailUrl.replace('%{width}', 853).replace('%{height}', 480);
            const response = await fetch(thumbnailUrl);
            
            if (!response.ok) {
                throw new Error(`Failed to fetch image: ${response.statusText}`);
            }

            // 1. Get the response data as a Blob
            const imageBlob = await response.blob();

            const base64 = await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.readAsDataURL(imageBlob);
            });

           return {
                url: thumbnailUrl,
                base64,
            };
        } catch (error) {
            console.error("Error fetching thumbnail bytes:", error);
            return null;
        }
    }

    static async migrate(object) {
        // run migrations of old data here
        if ((object.schemaVersion ?? null) !== "2026-04-06") {
            console.log(`Migrating ${object.uuid}, schemaVersion=${object.schemaVersion} ➡️ 2026-04-06`);
            if (object.thumbnailUrl) {
                // 2026-04-06: thumbnail is now stored as base64 in DB
                object.thumbnail = await this.fetchThumbnail(object.thumbnailUrl);
                delete object.thumbnailUrl;
            }
        }
        object.schemaVersion = VIDEO_SCHEMA_VERSION;
        return object;
    }
};

export default Video;