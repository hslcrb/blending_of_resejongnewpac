import { createHash } from 'node:crypto';
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: false, linkify: false });
const escape = md.utils.escapeHtml;

function chapterId(name) {
    return name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
}

export function renderJournal(template, source) {
    const front = source.match(/^---\r?\ndate: (\d{4}-\d{2}-\d{2})\r?\n---\r?\n/);
    if (!front) throw new Error('Journal source requires a YYYY-MM-DD date.');
    const date = front[1];
    const tokens = md.parse(source.slice(front[0].length), {});
    if (tokens[0]?.tag !== 'h1' || tokens[3]?.type !== 'paragraph_open') {
        throw new Error('Journal source requires a title and opening paragraph.');
    }
    const title = tokens[1].content;
    const headings = tokens.flatMap((token, i) => token.type === 'heading_open' && token.tag === 'h2' && token.level === 0 ? [i] : []);
    if (!headings.length || headings[0] !== 6) throw new Error('Begin a journal chapter after the opening paragraph.');
    const used = new Set();
    const chapters = headings.map((start, i) => {
        const heading = tokens[start + 1];
        const base = chapterId(heading.content) || 'chapter';
        let id = base;
        for (let n = 2; used.has(id); n++) id = base + '-' + n;
        used.add(id);
        return {
            id, heading: heading.content, index: String(i + 1).padStart(2, '0'),
            headingHtml: md.renderer.renderInline(heading.children, md.options, {}),
            html: md.renderer.render(tokens.slice(start + 3, headings[i + 1]), md.options, {}),
        };
    });
    const coverTitle = escape(title).replace(/ (개발기)$/, '<br><em>$1</em>');
    const fragment = {
        DATE: '<time datetime="' + date + '">' + date.replaceAll('-', '.') + '</time>',
        REVISION: createHash('sha256').update(source).digest('hex'),
        TITLE: coverTitle,
        LEDE: md.renderer.renderInline(tokens[4].children, md.options, {}),
        TOC: chapters.map(x => '<a href="#' + escape(x.id) + '">' + x.index + ' &nbsp; ' + escape(x.heading) + '</a>').join('\n'),
        ARTICLE: chapters.map(x => '<section id="' + escape(x.id) + '"><span class="kicker">' + x.index + ' / FIELD NOTE</span><h2>' + x.headingHtml + '</h2>\n' + x.html + '</section>').join('\n'),
    };
    for (const [key, content] of Object.entries(fragment)) {
        const mark = '<!-- JOURNAL_' + key + ' -->';
        if (template.split(mark).length !== 2) throw new Error('Expected exactly one journal marker: ' + key);
        template = template.replace(mark, () => content);
    }
    return template;
}
