(() => {
    'use strict';

    const format = 'second-teacher-notes';
    const filename = `${format}.json`;
    const backupLimit = 20;
    const databaseName = 'second-teacher-notes';
    let database;

    function openDatabase() {
        if (!database) database = new Promise((resolve, reject) => {
            const request = indexedDB.open(databaseName, 1);
            request.onupgradeneeded = () => request.result.createObjectStore('documents');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        return database;
    }

    async function read() {
        const db = await openDatabase();
        return new Promise((resolve, reject) => {
            const request = db.transaction('documents').objectStore('documents').get('notes');
            request.onsuccess = () => resolve(request.result ?? { current: null, versions: [] });
            request.onerror = () => reject(request.error);
        });
    }

    async function save(html, previous, label) {
        const db = await openDatabase();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('documents', 'readwrite');
            const store = tx.objectStore('documents');
            const request = store.get('notes');
            let updated;
            let conflict;
            tx.oncomplete = () => resolve(updated);
            tx.onabort = () => reject(conflict ?? tx.error);
            request.onsuccess = () => {
                const state = request.result ?? { current: null, versions: [] };
                if ((state.current?.id ?? null) !== previous.id) {
                    conflict = new Error('Конспект уже изменён в другой вкладке. Можно скачать черновик и открыть свежую версию.');
                    conflict.code = 'stale';
                    tx.abort();
                    return;
                }
                if (state.current && html === previous.html) {
                    updated = state;
                    return;
                }
                const current = { id: crypto.randomUUID(), html, savedAt: new Date().toISOString(), label };
                const versions = (previous.id || previous.html) && previous.html !== html
                    ? [{ ...previous, id: previous.id ?? crypto.randomUUID() }, ...state.versions].slice(0, backupLimit)
                    : state.versions;
                updated = { current, versions };
                store.put(updated, 'notes');
            };
        });
    }

    function serialize(document) {
        return JSON.stringify({ format, version: 1, savedAt: document.savedAt, html: document.html }, null, 2) + '\n';
    }

    function parse(text) {
        let document;
        try { document = JSON.parse(text); } catch { /* Проверяем формат ниже. */ }
        if (document?.format !== format || document.version !== 1 || typeof document.html !== 'string') {
            throw new Error('Файл не является резервной копией этого конспекта.');
        }
        return document.html;
    }

    function encode(text) {
        const bytes = new TextEncoder().encode(text);
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 0x4000) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x4000));
        }
        return btoa(binary);
    }

    function decode(base64) {
        return new TextDecoder().decode(Uint8Array.from(atob(base64), char => char.charCodeAt(0)));
    }

    class GitHubNotes {
        #token;
        #api;
        #branch;

        constructor(repository, token) {
            const name = repository.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '');
            if (!/^[\w-]+\/[\w.-]+$/.test(name) || /\/(?:\.|\.\.)$/.test(name)) {
                throw new Error('Укажите репозиторий в формате владелец/репозиторий.');
            }
            this.name = name;
            this.#token = token;
            this.#api = `https://api.github.com/repos/${name}`;
            this.base = undefined;
        }

        async #request(path, { method = 'GET', body, allowMissing = false, accept = 'application/vnd.github+json' } = {}) {
            const headers = {
                Accept: accept,
                Authorization: `Bearer ${this.#token}`,
                'X-GitHub-Api-Version': '2022-11-28'
            };
            if (body) headers['Content-Type'] = 'application/json';
            let response;
            try {
                response = await fetch(this.#api + path, {
                    method, headers, body: body && JSON.stringify(body), redirect: 'error',
                    cache: 'no-store', signal: AbortSignal.timeout(20000)
                });
            } catch {
                throw new Error('Связь с GitHub недоступна. Попробуйте ещё раз.');
            }
            if (allowMissing && response.status === 404) return null;
            if (response.status === 401) throw new Error('GitHub отклонил токен. Проверьте, активен ли он.');
            if (response.status === 403 || response.status === 404) throw new Error('Проверьте имя репозитория и разрешение токена на чтение и запись Contents.');
            if (response.status === 409 || response.status === 422) throw new Error('GitHub отклонил запись. Проверьте, что в репозитории есть README, и перечитайте версию с GitHub перед повтором.');
            if (!response.ok) throw new Error(`GitHub вернул ошибку ${response.status}.`);
            return response.json();
        }

        async connect() {
            const repository = await this.#request('');
            if (!repository.private) throw new Error('Для личного конспекта выберите закрытый репозиторий.');
            this.#branch = repository.default_branch;
            this.history = `https://github.com/${this.name}/commits/${encodeURIComponent(this.#branch)}/${filename}`;
            return this.read();
        }

        async read() {
            const file = await this.#request(`/contents/${filename}?ref=${encodeURIComponent(this.#branch)}`, {
                allowMissing: true, accept: 'application/vnd.github.object+json'
            });
            if (!file) return null;
            if (file.type !== 'file') throw new Error('Путь для конспекта на GitHub занят другим объектом.');
            const stored = file.encoding === 'base64' ? file : await this.#request(`/git/blobs/${file.sha}`);
            return { sha: file.sha, html: parse(decode(stored.content)) };
        }

        async save(document, sha) {
            const body = { message: 'Сохранить конспект', content: encode(serialize(document)), branch: this.#branch };
            if (sha) body.sha = sha;
            const saved = await this.#request(`/contents/${filename}`, { method: 'PUT', body });
            this.base = saved.content.sha;
        }
    }

    window.NotesStorage = { read, save, serialize, parse, GitHubNotes };
})();
