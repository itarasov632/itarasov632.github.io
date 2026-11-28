(() => {
    'use strict';

    const $ = name => document.getElementById(`notes-${name}`);
    const { GitHubNotes } = NotesStorage;
    const initial = { id: null, html: '', savedAt: null, label: 'Исходный конспект' };
    const styleProperties = [
        'color', 'background-color', 'font-family', 'font-size', 'font-style', 'font-weight',
        'text-decoration', 'text-align', 'text-indent', 'vertical-align', 'white-space', 'line-height',
        'margin-left', 'margin-right', 'margin-top', 'margin-bottom', 'margin-inline-start', 'margin-inline-end',
        'padding-left', 'padding-right', 'padding-inline-start', 'padding-inline-end', 'list-style-type',
        'width', 'height', 'border-width', 'border-style', 'border-color', 'border-collapse'
    ];
    const tags = 'a b blockquote br caption col colgroup del div em font h1 h2 h3 h4 h5 h6 hr i img li mark ol p pre s small span strike strong sub sup table tbody td th thead tfoot tr u ul';
    const attributes = 'align alt bgcolor border cellpadding cellspacing class color colspan dir face height href id rowspan size src start style title type value width';
    const date = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
    let current = initial;
    let versions = [];
    let editor;
    let editing = false;
    let busy = false;
    let cloudBusy = false;
    let ready = false;
    let cloud;
    let editStart = '';
    const assets = new Map();

    DOMPurify.addHook('uponSanitizeAttribute', (node, attribute) => {
        const { attrName, attrValue } = attribute;
        if (attrName === 'style') {
            const declarations = styleProperties.flatMap(property => {
                const value = node.style?.getPropertyValue(property);
                return value && !/url\s*\(|expression\s*\(|[{}\\]/i.test(value) ? [`${property}: ${value};`] : [];
            });
            attribute.attrValue = declarations.join(' ');
            attribute.keepAttr = declarations.length > 0;
        }
        if (attrName === 'class') attribute.keepAttr = attrValue === 'notes-toc';
        if (attrName === 'id') attribute.keepAttr = /^note-[\w.-]+$/.test(attrValue);
        if (attrName === 'href') attribute.keepAttr = /^(https?:\/\/|mailto:|#note-[\w.-]+$)/i.test(attrValue);
        if (attrName === 'src') attribute.keepAttr = node.localName === 'img' && /^data:image\/(png|jpe?g|gif|webp);base64,[a-z\d+/=\s]+$/i.test(attrValue);
    });

    function clean(html) {
        return DOMPurify.sanitize(html, {
            ALLOWED_TAGS: tags.split(' '), ALLOWED_ATTR: attributes.split(' '),
            ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false
        });
    }

    function message(text = '', error = false, target = 'status') {
        $(target).textContent = text;
        $(target).dataset.error = String(error);
    }

    function savedMessage() {
        return current.savedAt ? `Сохранено в браузере · ${date.format(new Date(current.savedAt))}` : '';
    }

    function hasDocument() {
        return Boolean(current.id || current.html);
    }

    function paint() {
        const locked = !ready || busy || cloudBusy;
        $('view-mode').setAttribute('aria-pressed', String(!editing));
        $('edit-mode').setAttribute('aria-pressed', String(editing));
        $('view-mode').disabled = locked;
        $('edit-mode').disabled = locked;
        $('backups').disabled = locked;
        $('github').disabled = !ready || busy;
        $('empty').querySelector('button').disabled = locked;
        $('view-actions').hidden = !ready || editing;
        $('edit-actions').hidden = !editing;
        $('reading').hidden = !ready || editing || !current.html;
        $('empty').hidden = !ready || editing || Boolean(current.html);
        $('editor').hidden = !editing;
        $('save').disabled = busy;
        $('cancel').disabled = busy;
    }

    function renderDocument() {
        $('reading').innerHTML = current.html;
        paint();
    }

    function loadAsset(filename) {
        if (!assets.has(filename)) {
            const loading = new Promise((resolve, reject) => {
                const css = filename.endsWith('.css');
                const element = document.createElement(css ? 'link' : 'script');
                const path = `../js/vendor/${filename}`;
                if (css) {
                    element.rel = 'stylesheet';
                    element.href = path;
                } else {
                    element.src = path;
                }
                element.onload = resolve;
                element.onerror = () => {
                    element.remove();
                    assets.delete(filename);
                    reject(new Error('Не удалось загрузить компоненты конспекта. Проверьте соединение и попробуйте снова.'));
                };
                document.head.append(element);
            });
            assets.set(filename, loading);
        }
        return assets.get(filename);
    }

    function initEditor() {
        if (editor) return;
        editor = Jodit.make($('input'), {
            language: 'ru', height: 'min(67vh, 760px)', minHeight: 280, toolbarAdaptive: false,
            toolbarSticky: false, showCharsCounter: false, showWordsCounter: false, showXPathInStatusbar: false,
            askBeforePasteHTML: false, askBeforePasteFromWord: false, disablePlugins: ['powered-by-jodit'],
            buttons: [
                'undo', 'redo', '|', 'paragraph', 'font', 'fontsize', '|', 'bold', 'italic', 'underline', 'strikethrough',
                'brush', 'superscript', 'subscript', '|', 'ul', 'ol', 'outdent', 'indent', 'align', '|',
                'link', 'table', 'image', 'hr', 'eraser'
            ],
            uploader: { insertImageAsBase64URI: true },
            cleanHTML: { cleanOnPaste: true, removeEmptyElements: false }
        });
        editor.editor.setAttribute('aria-label', 'Редактор текста конспекта');
        editor.editor.addEventListener('paste', event => {
            const html = event.clipboardData?.getData('text/html');
            if (!html) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const sanitized = clean(html);
            if (sanitized) editor.s.insertHTML(sanitized);
            else editor.s.insertHTML(document.createTextNode(event.clipboardData.getData('text/plain')));
        }, true);
    }

    async function beginEdit() {
        if (editing || busy || cloudBusy || !ready) return;
        busy = true;
        paint();
        try {
            if (!editor) {
                message('Загрузка редактора…');
                await Promise.all([loadAsset('jodit-4.21.0.min.css'), loadAsset('jodit-4.21.0.min.js')]);
            }
            editing = true;
            paint();
            initEditor();
            editor.value = current.html;
            editStart = editor.value;
            $('draft').hidden = true;
            message();
            editor.s.focus();
        } catch (error) {
            console.error(error);
            editing = false;
            message('Не удалось открыть редактор. Обновите страницу и попробуйте снова.', true);
        } finally {
            busy = false;
            paint();
        }
    }

    function discardEdit() {
        if (!editing || busy) return;
        if (editor.value !== editStart && !window.confirm('Закрыть редактирование без сохранения изменений?')) return;
        editing = false;
        paint();
        message(savedMessage());
        $('edit-mode').focus();
    }

    async function replaceDocument(html, label) {
        const state = await NotesStorage.save(html, current, label);
        current = state.current;
        versions = state.versions;
        renderDocument();
    }

    async function saveEditor() {
        if (!editing || busy) return;
        busy = true;
        paint();
        try {
            const html = editor.value === editStart ? current.html : clean(editor.value);
            await replaceDocument(html, 'Сохранение');
            editing = false;
            message(savedMessage());
        } catch (error) {
            $('draft').hidden = false;
            message(error.code === 'stale' ? error.message : 'Не удалось сохранить в браузере. Скачайте черновик, чтобы сохранить изменения.', true);
        } finally {
            busy = false;
            paint();
        }
        if (!editing) {
            $('edit-mode').focus();
            if (cloud) await syncToGitHub(false);
        }
    }

    function download(revision, name) {
        const file = new Blob([NotesStorage.serialize(revision)], { type: 'application/json' });
        const url = URL.createObjectURL(file);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${name}-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    function backups() {
        $('versions').replaceChildren();
        $('no-versions').hidden = versions.length > 0;
        $('download').disabled = !hasDocument();
        for (const revision of versions) {
            const row = document.createElement('li');
            const title = document.createElement('span');
            title.textContent = revision.savedAt ? `${date.format(new Date(revision.savedAt))} · ${revision.label}` : revision.label;
            const restore = document.createElement('button');
            restore.type = 'button';
            restore.textContent = 'Восстановить';
            restore.addEventListener('click', async () => {
                if (busy) return;
                busy = true;
                $('backup-dialog').close();
                paint();
                try {
                    await replaceDocument(revision.html, 'Восстановление копии');
                    message('Резервная копия восстановлена.');
                } catch (error) {
                    message(error.code === 'stale' ? error.message : 'Не удалось восстановить копию.', true);
                } finally {
                    busy = false;
                    paint();
                }
            });
            row.append(title, restore);
            $('versions').append(row);
        }
        $('backup-dialog').showModal();
    }

    async function importFile(file) {
        if (!file || busy) return;
        busy = true;
        $('backup-dialog').close();
        paint();
        message('Импорт конспекта…');
        try {
            if (file.size > 16 * 1024 * 1024) throw new Error('Выберите файл размером до 16 МБ.');
            const word = /\.docx$/i.test(file.name);
            if (word) await loadAsset('fflate-0.8.3.min.js');
            const html = clean(word ? importNotesDocx(await file.arrayBuffer()) : NotesStorage.parse(await file.text()));
            await replaceDocument(html, word ? 'Импорт из Word' : 'Импорт копии');
            message(word ? 'Конспект импортирован из Word и сохранён в браузере.' : 'Копия открыта и сохранена в браузере.');
        } catch (error) {
            message(`Импорт не выполнен. ${error instanceof DOMException ? 'Проверьте доступ к хранилищу браузера.' : error.message}`, true);
        } finally {
            busy = false;
            paint();
        }
    }

    function paintCloud() {
        $('cloud-form').hidden = Boolean(cloud);
        $('cloud-actions').hidden = !cloud;
        $('connect').disabled = cloudBusy;
        $('cloud-save').disabled = cloudBusy || !hasDocument();
        $('cloud-load').disabled = cloudBusy;
        $('disconnect').disabled = cloudBusy;
        if (cloud) {
            $('cloud-repo').textContent = cloud.name;
            $('cloud-history').href = cloud.history;
        }
    }

    function cloudMessage(text, error = false) {
        message(text, error, 'cloud-status');
        if (!$('cloud-dialog').open && !editing) message(text, error);
    }

    async function cloudOperation(action, errorPrefix = '') {
        if (cloudBusy) return;
        cloudBusy = true;
        paint();
        paintCloud();
        try {
            await action();
        } catch (error) {
            cloudMessage(errorPrefix + error.message, true);
        } finally {
            cloudBusy = false;
            paint();
            paintCloud();
        }
    }

    async function syncToGitHub(manual) {
        const localMessage = current.id ? 'Сохранено в браузере. ' : '';
        await cloudOperation(async () => {
            if (!hasDocument()) return;
            if (!current.id) await replaceDocument(current.html, 'Исходный конспект');
            const revision = current;
            cloudMessage('Синхронизация с GitHub…');
            const remote = await cloud.read();
            const sha = remote?.sha ?? null;
            if (remote && clean(remote.html) === revision.html) {
                cloud.base = sha;
            } else {
                if (remote && sha !== cloud.base) {
                    if (!manual) {
                        cloudMessage('Сохранено в браузере. На GitHub есть другая версия. Откройте меню GitHub, чтобы выбрать версию.', true);
                        return;
                    }
                    if (!window.confirm('Сохранить этот конспект на GitHub? Прежняя версия останется в истории коммитов.')) {
                        cloudMessage('Выберите нужную версию конспекта.');
                        return;
                    }
                }
                await cloud.save(revision, sha);
            }
            cloudMessage('Конспект сохранён в браузере и на GitHub.');
        }, localMessage);
    }

    $('view-mode').addEventListener('click', discardEdit);
    $('edit-mode').addEventListener('click', beginEdit);
    $('cancel').addEventListener('click', discardEdit);
    $('save').addEventListener('click', saveEditor);
    $('draft').addEventListener('click', () => download({ html: clean(editor.value), savedAt: new Date().toISOString() }, 'Черновик конспекта'));
    $('backups').addEventListener('click', backups);
    $('download').addEventListener('click', () => download(current, 'Конспект'));
    $('github').addEventListener('click', () => { paintCloud(); $('cloud-dialog').showModal(); });
    document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
    document.querySelectorAll('[data-import-notes]').forEach(button => button.addEventListener('click', () => $('file').click()));
    $('file').addEventListener('change', () => {
        const [file] = $('file').files;
        $('file').value = '';
        importFile(file);
    });
    $('cloud-form').addEventListener('submit', event => {
        event.preventDefault();
        cloudOperation(async () => {
            const token = $('token').value.trim();
            $('token').value = '';
            const session = new GitHubNotes($('repository').value, token);
            cloudMessage('Подключение к GitHub…');
            const remote = await session.connect();
            cloud = session;
            const html = remote && clean(remote.html);
            if (!hasDocument() && remote) {
                await replaceDocument(html, 'Версия с GitHub');
                cloud.base = remote.sha;
                cloudMessage('Конспект открыт с GitHub и сохранён в браузере.');
            } else if (!remote || current.html === html) {
                cloud.base = remote?.sha ?? null;
                cloudMessage('GitHub подключён. Копия будет обновляться при сохранении конспекта.');
            } else {
                cloudMessage('GitHub подключён. Версии расходятся. Выберите, какую из них открыть или сохранить.');
            }
        });
    });
    $('cloud-save').addEventListener('click', () => syncToGitHub(true));
    $('cloud-load').addEventListener('click', () => cloudOperation(async () => {
        cloudMessage('Загрузка версии с GitHub…');
        const remote = await cloud.read();
        if (!remote) {
            cloudMessage('На GitHub пока нет копии конспекта.');
            return;
        }
        await replaceDocument(clean(remote.html), 'Версия с GitHub');
        cloud.base = remote.sha;
        cloudMessage('Конспект открыт с GitHub и сохранён в браузере.');
    }));
    $('disconnect').addEventListener('click', () => {
        cloud = undefined;
        paintCloud();
        cloudMessage('GitHub отключён.');
    });

    document.addEventListener('keydown', event => {
        if (!editing || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
        event.preventDefault();
        saveEditor();
    });
    window.addEventListener('beforeunload', event => {
        if (editing && editor?.value !== editStart) event.preventDefault();
    });

    function readLocalCopy() {
        return new Promise(resolve => {
            const script = document.createElement('script');
            script.src = '../js/data/notes-initial.local.js';
            script.onload = () => {
                resolve(window.initialLessonNotes ?? '');
                delete window.initialLessonNotes;
                script.remove();
            };
            script.onerror = () => { script.remove(); resolve(''); };
            document.head.append(script);
        });
    }

    async function initialize() {
        try {
            const state = await NotesStorage.read();
            current = state.current ?? initial;
            versions = state.versions;
        } catch {
            message('Хранилище браузера недоступно.', true);
        }
        if (!current.id && (location.protocol === 'file:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))) {
            current = { ...initial, html: clean(await readLocalCopy()) };
        }
        ready = true;
        renderDocument();
        if ($('status').dataset.error !== 'true') message(savedMessage());
    }

    initialize();
})();
