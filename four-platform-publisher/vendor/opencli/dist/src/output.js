/**
 * Output formatting: table, JSON, Markdown, CSV, YAML.
 */
import { emitResult } from './command-output.js';
import Table from 'cli-table3';
import yaml from 'js-yaml';
import { normalizeOutputFormat } from './output-format.js';
function normalizeRows(data) {
    if (Array.isArray(data))
        return data;
    if (data && typeof data === 'object')
        return [data];
    return [{ value: data }];
}
function resolveColumns(rows, opts) {
    return opts.columns ?? Object.keys(rows[0] ?? {});
}
export function render(data, opts = {}) {
    const fmt = normalizeOutputFormat(opts.fmt ?? 'json');
    if (fmt === 'json') {
        emitResult(data);
        return;
    }
    switch (fmt) {
        case 'plain':
            renderPlain(data);
            break;
        case 'md':
        case 'markdown':
            renderMarkdown(data, opts);
            break;
        case 'csv':
            renderCsv(data, opts);
            break;
        case 'yaml':
        case 'yml':
            renderYaml(data);
            break;
        default:
            renderTable(data, opts);
            break;
    }
}
function renderTable(data, opts) {
    const rows = normalizeRows(data);
    if (!rows.length) {
        console.log('(no data)');
        return;
    }
    const columns = resolveColumns(rows, opts);
    const header = columns.map(c => capitalize(c));
    const table = new Table({
        head: [...header],
        style: { head: [], border: [] },
        wordWrap: true,
        wrapOnWordBoundary: true,
    });
    for (const row of rows) {
        table.push(columns.map(c => {
            const v = row[c];
            return v === null || v === undefined ? '' : String(v);
        }));
    }
    console.log();
    if (opts.title)
        console.log(`  ${opts.title}`);
    console.log(table.toString());
    const footer = [];
    footer.push(`${rows.length} items`);
    if (opts.elapsed !== undefined)
        footer.push(`${opts.elapsed.toFixed(1)}s`);
    if (opts.source)
        footer.push(opts.source);
    if (opts.footerExtra)
        footer.push(opts.footerExtra);
    console.log(footer.join(' · '));
}
function renderPlain(data) {
    const rows = normalizeRows(data);
    if (!rows.length)
        return;
    // Single-row single-field shortcuts for chat-style commands.
    if (rows.length === 1) {
        const row = rows[0];
        const entries = Object.entries(row);
        if (entries.length === 1) {
            const [key, value] = entries[0];
            if (key === 'response' || key === 'content' || key === 'markdown' || key === 'text' || key === 'value') {
                console.log(String(value ?? ''));
                return;
            }
        }
    }
    rows.forEach((row, index) => {
        const entries = Object.entries(row).filter(([, value]) => value !== undefined && value !== null && String(value) !== '');
        entries.forEach(([key, value]) => {
            console.log(`${key}: ${value}`);
        });
        if (index < rows.length - 1)
            console.log('');
    });
}
function markdownCell(value) {
    return String(value ?? '').replace(/\|/g, '\\|')
        // Any embedded line break would split the physical table row.
        .replace(/\r\n?|\n/g, '<br>');
}
function renderMarkdown(data, opts) {
    const rows = normalizeRows(data);
    if (!rows.length)
        return;
    if (rows.length === 1) {
        const entries = Object.entries(rows[0]);
        if (entries.length === 1) {
            const [key, value] = entries[0];
            if (key === 'content' || key === 'markdown' || key === 'text' || key === 'value') {
                console.log(String(value ?? ''));
                return;
            }
        }
    }
    const columns = resolveColumns(rows, opts);
    console.log('| ' + columns.map(markdownCell).join(' | ') + ' |');
    console.log('| ' + columns.map(() => '---').join(' | ') + ' |');
    for (const row of rows) {
        console.log('| ' + columns.map(c => markdownCell(row[c])).join(' | ') + ' |');
    }
}
function csvCell(value) {
    const text = String(value ?? '');
    return text.includes(',') || text.includes('"') || text.includes('\n') || text.includes('\r')
        ? `"${text.replace(/"/g, '""')}"` : text;
}
function renderCsv(data, opts) {
    const rows = normalizeRows(data);
    if (!rows.length)
        return;
    const columns = resolveColumns(rows, opts);
    console.log(columns.map(csvCell).join(','));
    for (const row of rows) {
        console.log(columns.map(c => csvCell(row[c])).join(','));
    }
}
function renderYaml(data) {
    console.log(yaml.dump(data, { sortKeys: false, lineWidth: 120, noRefs: true }));
}
function capitalize(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
}
