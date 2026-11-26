import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';

test('replace_in_page edits stored source in place and saves nothing on a bad match', async () => {
  const pages: Record<string, any> = {
    '1': { id: 1, book_id: 2, slug: 'wysiwyg', name: 'W', editor: 'wysiwyg', markdown: '',
      raw_html: '<p>Sent by its location&nbsp;ID</p><p>Once</p><p>Twice</p><p>Twice</p>' },
    '3': { id: 3, book_id: 2, slug: 'md', name: 'M', editor: 'markdown', raw_html: '<p>x</p>',
      markdown: '# Title\n\nOld line\n' }
  };
  const writes: { url: string; body: any }[] = [];
  const api = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const match = req.url?.match(/^\/api\/pages\/(\d+)$/);
    if (match && req.method === 'GET') {
      res.end(JSON.stringify(pages[match[1]]));
    } else if (match && req.method === 'PUT') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const data = JSON.parse(body);
      writes.push({ url: req.url!, body: data });
      res.end(JSON.stringify({ ...pages[match[1]], revision_count: 2 }));
    } else {
      res.end(JSON.stringify({ data: [{ id: 2, slug: 'book' }], total: 1 }));
    }
  });
  await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
  const port = (api.address() as any).port;
  const client = new Client({ name: 'bookstack-replace', version: '1' });
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', fileURLToPath(new URL('./index.ts', import.meta.url))],
    env: {
      ...env, MCP_TRANSPORT: 'stdio', MCP_OAUTH_ENABLE: 'false',
      BOOKSTACK_BASE_URL: `http://127.0.0.1:${port}`,
      BOOKSTACK_TOKEN_ID: 'test', BOOKSTACK_TOKEN_SECRET: 'test',
      BOOKSTACK_ENABLE_WRITE: 'true'
    },
    stderr: 'pipe'
  });
  try {
    await client.connect(transport);

    const ok = await client.callTool({
      name: 'replace_in_page',
      arguments: { id: 1, edits: [
        { old_text: 'location&nbsp;ID', new_text: 'location ID, plus the second step' },
        { old_text: '<p>Once</p>', new_text: '' }
      ], changelog: 'Second step' }
    });
    assert.notEqual(ok.isError, true, JSON.stringify(ok));
    const result = JSON.parse((ok.content as any)[0].text);
    assert.equal(result.edited_format, 'html');
    assert.equal(result.replacements, 2);

    const md = await client.callTool({
      name: 'replace_in_page', arguments: { id: 3, edits: [{ old_text: 'Old line', new_text: 'New $& line' }] }
    });
    assert.notEqual(md.isError, true, JSON.stringify(md));

    assert.deepEqual(writes, [
      { url: '/api/pages/1', body: {
        html: '<p>Sent by its location ID, plus the second step</p><p>Twice</p><p>Twice</p>', changelog: 'Second step' } },
      { url: '/api/pages/3', body: { markdown: '# Title\n\nNew $& line\n' } }
    ]);

    for (const old_text of ['<p>Twice</p>', 'Not there']) {
      const bad = await client.callTool({
        name: 'replace_in_page',
        arguments: { id: 1, edits: [{ old_text: 'location&nbsp;ID', new_text: 'x' }, { old_text, new_text: 'y' }] }
      });
      assert.equal(bad.isError, true);
    }
    assert.equal(writes.length, 2, 'a failed edit must not save anything');
  } finally {
    await client.close();
    await transport.close();
    await new Promise<void>(resolve => api.close(() => resolve()));
  }
});
