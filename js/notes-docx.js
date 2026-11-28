(() => {
    'use strict';

    const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const mainParts = new Set(['word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels']);
    const imageTypes = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp' };
    const markers = { lowerLetter: 'a', upperLetter: 'A', lowerRoman: 'i', upperRoman: 'I' };
    const highlights = {
        yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff',
        blue: '#0000ff', red: '#ff0000', black: '#000000', white: '#ffffff',
        darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080',
        darkRed: '#800000', darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0'
    };

    function child(node, name) {
        return Array.from(node?.children ?? []).find(item => item.localName === name && item.namespaceURI === word);
    }

    function attr(node, name = 'val') {
        return node?.getAttributeNS(word, name) ?? null;
    }

    function value(node, name) {
        return attr(child(node, name));
    }

    function byName(node, name) {
        return Array.from(node?.getElementsByTagNameNS(word, name) ?? []);
    }

    function xml(parts, name) {
        if (!parts[name]) return null;
        const doc = new DOMParser().parseFromString(new TextDecoder().decode(parts[name]), 'application/xml');
        if (doc.querySelector('parsererror') || doc.doctype) throw new Error('В файле Word есть повреждённые данные.');
        return doc;
    }

    function properties(biggest, smallest) {
        const result = new Map(biggest);
        for (const item of smallest?.children ?? []) result.set(item.localName, item);
        return result;
    }

    function anchor(name) {
        return `note-${name.replace(/[^a-zA-Z0-9_.-]/g, '_')}`;
    }

    function color(value) {
        return /^[a-f\d]{6}$/i.test(value ?? '') ? `#${value}` : '';
    }

    function setLength(style, property, amount, scale = 20, unit = 'pt') {
        if (amount !== null && /^-?\d+$/.test(amount)) style[property] = `${Number(amount) / scale}${unit}`;
    }

    function styleRun(span, settings) {
        const enabled = name => settings.has(name) && !['0', 'false', 'off', 'none'].includes(attr(settings.get(name)));
        const font = attr(settings.get('rFonts'), 'ascii');
        if (font) span.style.fontFamily = `"${font.replace(/["\\]/g, '')}"`;
        setLength(span.style, 'fontSize', attr(settings.get('sz')), 2);
        span.style.color = color(attr(settings.get('color')));
        span.style.backgroundColor = highlights[attr(settings.get('highlight'))] || color(attr(settings.get('shd'), 'fill'));
        if (enabled('b')) span.style.fontWeight = 'bold';
        if (enabled('i')) span.style.fontStyle = 'italic';
        const decoration = [enabled('u') && 'underline', enabled('strike') && 'line-through'].filter(Boolean);
        if (decoration.length) span.style.textDecoration = decoration.join(' ');
        if (enabled('rtl')) span.dir = 'rtl';
        const align = attr(settings.get('vertAlign'));
        if (align === 'superscript' || align === 'subscript') span.style.verticalAlign = align === 'superscript' ? 'super' : 'sub';
    }

    function styleBlock(block, settings, listed) {
        const align = attr(settings.get('jc'));
        block.style.textAlign = ({ start: 'start', end: 'end', left: 'left', right: 'right', center: 'center', both: 'justify' })[align] || '';
        const rtl = settings.has('bidi') && !['0', 'false', 'off'].includes(attr(settings.get('bidi')));
        if (rtl) block.dir = 'rtl';
        const indent = settings.get('ind');
        if (!listed) setLength(block.style, rtl ? 'marginRight' : 'marginLeft', attr(indent, 'start') ?? attr(indent, rtl ? 'right' : 'left'), 15, 'px');
        setLength(block.style, rtl ? 'marginLeft' : 'marginRight', attr(indent, 'end') ?? attr(indent, rtl ? 'left' : 'right'), 15, 'px');
        setLength(block.style, 'textIndent', attr(indent, 'firstLine'));
        const spacing = settings.get('spacing');
        setLength(block.style, 'marginTop', attr(spacing, 'before'));
        setLength(block.style, 'marginBottom', attr(spacing, 'after'));
        if (attr(spacing, 'lineRule') === 'auto' && Number(attr(spacing, 'line')) > 0) {
            block.style.lineHeight = Number(attr(spacing, 'line')) / 240;
        }
    }

    window.importNotesDocx = function importNotesDocx(buffer) {
        let total = 0;
        const parts = fflate.unzipSync(new Uint8Array(buffer), {
            filter({ name, originalSize }) {
                if (!mainParts.has(name) && !/^word\/media\/[\w.-]+$/i.test(name)) return false;
                total += originalSize;
                if (total > 24 * 1024 * 1024) throw new Error('Распакованный файл Word слишком большой.');
                return true;
            }
        });
        const body = byName(xml(parts, 'word/document.xml'), 'body')[0];
        if (!body) throw new Error('В файле не найден документ Word.');

        const styles = xml(parts, 'word/styles.xml');
        const styleIds = new Map(byName(styles, 'style').map(item => [attr(item, 'styleId'), item]));
        const defaults = byName(styles, 'docDefaults')[0];
        const defaultRun = properties([], child(child(defaults, 'rPrDefault'), 'rPr'));
        const defaultBlock = properties([], child(child(defaults, 'pPrDefault'), 'pPr'));
        const normalStyle = byName(styles, 'style').find(item => attr(item, 'type') === 'paragraph' && attr(item, 'default') === '1');
        function inherit(map, id, kind) {
            const chain = new Set();
            while (styleIds.has(id) && !chain.has(id)) {
                chain.add(id);
                id = value(styleIds.get(id), 'basedOn');
            }
            for (const styleId of [...chain].reverse()) map = properties(map, child(styleIds.get(styleId), kind));
            return map;
        }

        const relationships = xml(parts, 'word/_rels/document.xml.rels');
        const targets = new Map(Array.from(relationships?.documentElement.children ?? [], item => [item.getAttribute('Id'), item.getAttribute('Target')]));
        const numbering = xml(parts, 'word/numbering.xml');
        const abstracts = new Map(byName(numbering, 'abstractNum').map(item => [attr(item, 'abstractNumId'), item]));
        const lists = new Map(byName(numbering, 'num').map(item => [attr(item, 'numId'), item]));
        const counters = new Map();

        function renderImage(item, into) {
            const blip = item.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 'blip')[0];
            const target = targets.get(blip?.getAttributeNS(rel, 'embed')) ?? '';
            const name = target.startsWith('/') ? target.slice(1) : `word/${target}`;
            const media = /^word\/media\/[\w.-]+$/i.test(name) && parts[name];
            const type = imageTypes[name.split('.').pop().toLowerCase()];
            if (!media || !type) return;
            const image = document.createElement('img');
            const drawing = item.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', '*');
            const extent = [...drawing].find(element => element.localName === 'extent');
            const description = [...drawing].find(element => element.localName === 'docPr');
            if (Number(extent?.getAttribute('cx')) > 0) image.width = Math.round(Number(extent.getAttribute('cx')) / 9525);
            image.alt = description?.getAttribute('descr') ?? '';
            image.src = `data:image/${type};base64,${btoa(fflate.strFromU8(media, true))}`;
            into.append(image);
        }

        function renderInline(node, into, inherited) {
            for (const item of node.children) {
                switch (item.localName) {
                    case 'r': {
                        const own = child(item, 'rPr');
                        const settings = properties(inherit(inherited, value(own, 'rStyle'), 'rPr'), own);
                        if (settings.has('webHidden') && !['0', 'false', 'off'].includes(attr(settings.get('webHidden')))) break;
                        const span = document.createElement('span');
                        styleRun(span, settings);
                        for (const part of item.children) {
                            if (part.localName === 't') span.append(part.textContent);
                            if (part.localName === 'br' || part.localName === 'cr') span.append(document.createElement('br'));
                            if (part.localName === 'tab') span.append('\u00a0\u00a0\u00a0\u00a0');
                            if (part.localName === 'noBreakHyphen') span.append('\u2011');
                            if (part.localName === 'softHyphen') span.append('\u00ad');
                            if (part.localName === 'drawing') renderImage(part, span);
                        }
                        if (span.hasChildNodes()) {
                            if (span.getAttribute('style') || span.dir) into.append(span);
                            else into.append(...span.childNodes);
                        }
                        break;
                    }
                    case 'hyperlink': {
                        const href = attr(item, 'anchor') ? `#${anchor(attr(item, 'anchor'))}` : targets.get(item.getAttributeNS(rel, 'id'));
                        const link = document.createElement('a');
                        if (href && /^(#note-|https?:\/\/|mailto:)/i.test(href)) link.setAttribute('href', href);
                        renderInline(item, link, inherited);
                        if (link.hasAttribute('href')) into.append(link);
                        else into.append(...link.childNodes);
                        break;
                    }
                    case 'bookmarkStart': {
                        const name = attr(item, 'name');
                        if (!name || name === '_GoBack') break;
                        if (!into.id) into.id = anchor(name);
                        else {
                            const extra = document.createElement('span');
                            extra.id = anchor(name);
                            into.append(extra);
                        }
                        break;
                    }
                    case 'ins':
                    case 'smartTag':
                    case 'sdtContent':
                    case 'sdt':
                        renderInline(item, into, inherited);
                        break;
                }
            }
        }

        function renderBlocks(node, into) {
            const stack = [];
            for (const item of node.children) {
                if (item.localName === 'sdt') {
                    stack.length = 0;
                    const box = document.createElement('div');
                    if (value(child(child(item, 'sdtPr'), 'docPartObj'), 'docPartGallery') === 'Table of Contents') box.className = 'notes-toc';
                    const content = child(item, 'sdtContent');
                    if (content) renderBlocks(content, box);
                    into.append(box);
                    continue;
                }
                if (item.localName === 'tbl') {
                    stack.length = 0;
                    const table = document.createElement('table');
                    for (const row of Array.from(item.children).filter(element => element.localName === 'tr')) {
                        const cells = table.insertRow();
                        for (const cell of Array.from(row.children).filter(element => element.localName === 'tc')) {
                            const target = cells.insertCell();
                            const colspan = Number(value(child(cell, 'tcPr'), 'gridSpan'));
                            if (colspan > 1) target.colSpan = colspan;
                            renderBlocks(cell, target);
                        }
                    }
                    into.append(table);
                    continue;
                }
                if (item.localName !== 'p') continue;
                const own = child(item, 'pPr');
                const styleId = value(own, 'pStyle') ?? attr(normalStyle, 'styleId');
                const settings = properties(inherit(defaultBlock, styleId, 'pPr'), own);
                const numPr = settings.get('numPr');
                const numId = value(numPr, 'numId');
                const num = lists.get(numId);
                const level = Number(value(numPr, 'ilvl') ?? 0);
                const override = byName(num, 'lvlOverride').find(entry => Number(attr(entry, 'ilvl')) === level);
                const abstract = abstracts.get(value(num, 'abstractNumId'));
                const listStyle = child(override, 'lvl') ?? byName(abstract, 'lvl').find(entry => Number(attr(entry, 'ilvl')) === level);
                const format = value(listStyle, 'numFmt');
                const listed = Boolean(listStyle && format !== 'none');
                const outline = Number(attr(settings.get('outlineLvl')) ?? 9);
                const block = document.createElement(listed ? 'li' : (outline < 6 ? `h${outline + 1}` : 'p'));
                styleBlock(block, settings, listed);
                renderInline(item, block, inherit(defaultRun, styleId, 'rPr'));
                if (!block.hasChildNodes()) block.append(document.createElement('br'));

                if (!listed) {
                    stack.length = 0;
                    into.append(block);
                    continue;
                }
                const bullet = format === 'bullet';
                while (stack.length && (stack.at(-1).level > level || stack.at(-1).level === level && stack.at(-1).id !== numId)) stack.pop();
                const key = `${numId}:${level}`;
                const position = counters.get(key) ?? Number(value(override, 'startOverride') ?? value(listStyle, 'start') ?? 1);
                counters.set(key, position + 1);
                for (const counterKey of counters.keys()) {
                    if (counterKey.startsWith(`${numId}:`) && Number(counterKey.split(':')[1]) > level) counters.delete(counterKey);
                }
                if (!stack.length || stack.at(-1).level !== level) {
                    const list = document.createElement(bullet ? 'ul' : 'ol');
                    if (markers[format]) list.type = markers[format];
                    if (!bullet && position !== 1) list.start = position;
                    (stack.at(-1)?.list.lastElementChild ?? into).append(list);
                    stack.push({ id: numId, level, list });
                }
                stack.at(-1).list.append(block);
            }
        }

        const documentBody = document.createElement('div');
        renderBlocks(body, documentBody);
        return documentBody.innerHTML;
    };
})();
