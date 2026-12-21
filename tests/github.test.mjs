import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubClient, GithubError } from '../src/github.mjs';
import { gitBlobSha } from '../src/util.mjs';

class FakeClient {
  constructor(remoteFiles = {}) {
    this.refs = new Map();
    this.blobs = new Map();
    this.trees = new Map();
    this.commits = new Map();
    this.uploads = [];
    this.treeCalls = [];
    this.commitCalls = [];
    this.refCalls = [];
    this.initializeCalls = 0;
    this.defaultBranch = 'main';
    this.files = { ...remoteFiles };
    this.empty = Object.keys(remoteFiles).length === 0;
    if (!this.empty) {
      const treeSha = 'tree-old';
      const entries = Object.entries(remoteFiles).map(([p, content]) => {
        const sha = gitBlobSha(Buffer.from(content));
        this.blobs.set(sha, Buffer.from(content));
        return { path: p, mode: '100644', type: 'blob', sha };
      });
      this.trees.set(treeSha, { sha: treeSha, tree: entries, truncated: false });
      this.commits.set('commit-old', { sha: 'commit-old', tree: { sha: treeSha } });
      this.refs.set('main', 'commit-old');
    }
  }

  _assertGitReady() {
    if (this.empty) {
      throw new GithubError(409, '仓库还是空的（Git Repository is empty）', { message: 'Git Repository is empty.' }, '/git/blobs');
    }
  }

  async getRef(_owner, _repo, branch) { return this.refs.get(branch) || null; }
  async getCommit(_o, _r, sha) { return this.commits.get(sha); }
  async getTree(_o, _r, sha) { return this.trees.get(sha); }
  async isRepoEmpty() { return this.empty; }
  async initializeRepo() {
    this.initializeCalls += 1;
    if (!this.empty) return { commit: { sha: this.refs.get(this.defaultBranch) || null } };
    this.empty = false;
    const content = Buffer.from('# SiteForge\n\n此仓库由 SiteForge 自动初始化。\n', 'utf8');
    const blobSha = gitBlobSha(content);
    this.blobs.set(blobSha, content);
    const treeSha = `tree-init-${this.initializeCalls}`;
    this.trees.set(treeSha, {
      sha: treeSha,
      tree: [{ path: 'README.md', mode: '100644', type: 'blob', sha: blobSha }],
      truncated: false,
    });
    const commitSha = `commit-init-${this.initializeCalls}`;
    this.commits.set(commitSha, { sha: commitSha, tree: { sha: treeSha } });
    this.refs.set(this.defaultBranch, commitSha);
    return { commit: { sha: commitSha } };
  }
  async createBlob(_o, _r, buffer) {
    this._assertGitReady();
    const sha = gitBlobSha(buffer);
    this.blobs.set(sha, buffer);
    this.uploads.push({ sha, size: buffer.length });
    return sha;
  }
  async createTree(_o, _r, entries, baseTree) {
    this._assertGitReady();
    this.treeCalls.push({ entries, baseTree });
    const sha = `tree-${this.treeCalls.length}`;
    const previous = baseTree ? (this.trees.get(baseTree)?.tree || []) : [];
    const map = new Map(previous.map((e) => [e.path, { ...e }]));
    for (const entry of entries) {
      if (entry.sha === null) map.delete(entry.path);
      else map.set(entry.path, entry);
    }
    this.trees.set(sha, { sha, tree: [...map.values()], truncated: false });
    return sha;
  }
  async createCommit(_o, _r, payload) {
    this._assertGitReady();
    this.commitCalls.push(payload);
    const sha = `commit-${this.commitCalls.length}`;
    this.commits.set(sha, { sha, ...payload });
    return sha;
  }
  async createRef(_o, _r, branch, sha) { this.refs.set(branch, sha); this.refCalls.push({ branch, sha }); }
  async updateRef(_o, _r, branch, sha) { this.refs.set(branch, sha); this.refCalls.push({ branch, sha }); }
}

test('快照推送只上传变化的文件，并支持删除', async () => {
  const fake = new FakeClient({
    'index.html': '<h1>old</h1>',
    'keep.txt': 'same',
    'stale.txt': 'remove me',
    'sub/a.js': 'console.log(1)',
  });
  const files = [
    { path: 'index.html', buffer: Buffer.from('<h1>new</h1>') },
    { path: 'keep.txt', buffer: Buffer.from('same') },
    { path: 'sub/a.js', buffer: Buffer.from('console.log(2)') },
    { path: 'new.txt', buffer: Buffer.from('hello') },
  ];
  const result = await GitHubClient.prototype.pushSnapshot.call(
    fake, 'o', 'r', 'main', files, 'deploy',
    { prune: true, onProgress: () => {} },
  );
  assert.equal(result.changed, 3);
  assert.equal(result.deleted, 1);
  assert.equal(result.unchanged, false);
  assert.equal(fake.uploads.length, 3);
  const tree = fake.treeCalls[0];
  assert.equal(tree.baseTree, 'tree-old');
  const deleted = tree.entries.find((e) => e.path === 'stale.txt');
  assert.equal(deleted.sha, null);
  assert.equal(tree.entries.find((e) => e.path === 'keep.txt'), undefined);
  assert.deepEqual(fake.commitCalls[0].parents, ['commit-old']);
  assert.equal(fake.refs.get('main'), result.sha);
  assert.equal(fake.initializeCalls, 0);
});

test('内容没有变化时不创建提交', async () => {
  const fake = new FakeClient({ 'index.html': 'same' });
  const result = await GitHubClient.prototype.pushSnapshot.call(
    fake, 'o', 'r', 'main', [{ path: 'index.html', buffer: Buffer.from('same') }], 'deploy',
    { prune: true, onProgress: () => {} },
  );
  assert.equal(result.unchanged, true);
  assert.equal(fake.commitCalls.length, 0);
  assert.equal(fake.refCalls.length, 0);
});

test('空仓库首次推送会先初始化，再创建分支', async () => {
  const fake = new FakeClient();
  const result = await GitHubClient.prototype.pushSnapshot.call(
    fake, 'o', 'r', 'gh-pages', [{ path: 'index.html', buffer: Buffer.from('hi') }], 'deploy',
    { prune: true, onProgress: () => {} },
  );
  assert.equal(fake.initializeCalls, 1);
  assert.equal(fake.empty, false);
  assert.equal(result.unchanged, false);
  assert.equal(fake.uploads.length, 1);
  assert.deepEqual(fake.commitCalls[0].parents, []);
  assert.equal(fake.refCalls[0].branch, 'gh-pages');
  assert.equal(fake.refs.get('main'), 'commit-init-1');
  assert.equal(fake.refs.get('gh-pages'), result.sha);
});

test('空仓库首次推送到默认分支时会基于初始化提交继续', async () => {
  const fake = new FakeClient();
  const result = await GitHubClient.prototype.pushSnapshot.call(
    fake, 'o', 'r', 'main', [{ path: 'index.html', buffer: Buffer.from('hi') }], 'deploy',
    { onProgress: () => {} },
  );
  assert.equal(fake.initializeCalls, 1);
  assert.equal(fake.treeCalls[0].baseTree, 'tree-init-1');
  assert.deepEqual(fake.commitCalls[0].parents, ['commit-init-1']);
  assert.equal(fake.refs.get('main'), result.sha);
});

test('非空仓库新建分支时不会触发空仓库初始化', async () => {
  const fake = new FakeClient({ 'README.md': '# existing' });
  const result = await GitHubClient.prototype.pushSnapshot.call(
    fake, 'o', 'r', 'gh-pages', [{ path: 'index.html', buffer: Buffer.from('hi') }], 'deploy',
    { prune: true, onProgress: () => {} },
  );
  assert.equal(fake.initializeCalls, 0);
  assert.deepEqual(fake.commitCalls[0].parents, []);
  assert.equal(fake.refs.get('gh-pages'), result.sha);
});

test('新建仓库默认开启 auto_init', async () => {
  const client = new GitHubClient('token');
  let captured = null;
  client.request = async (method, path, options) => {
    captured = { method, path, body: options.body };
    return { name: 'demo', default_branch: 'main', private: false };
  };
  const repo = await client.createRepo({ name: 'demo', privateRepo: false, description: '站点' });
  assert.equal(captured.method, 'POST');
  assert.equal(captured.path, '/user/repos');
  assert.equal(captured.body.auto_init, true);
  assert.equal(repo.default_branch, 'main');
});

test('空仓库检测与初始化通过 GitHub 的 commits / Contents API', async () => {
  const client = new GitHubClient('token');
  const calls = [];
  client.request = async (method, path, options = {}) => {
    calls.push({ method, path, allowStatus: options.allowStatus, body: options.body });
    if (method === 'GET') return { message: 'Git Repository is empty.' };
    return { commit: { sha: 'init' } };
  };
  assert.equal(await client.isRepoEmpty('o', 'r'), true);
  await client.initializeRepo('o', 'r');
  assert.deepEqual(calls[0].allowStatus, [409]);
  assert.equal(calls[0].path, '/repos/o/r/commits?per_page=1');
  assert.equal(calls[1].method, 'PUT');
  assert.equal(calls[1].path, '/repos/o/r/contents/README.md');
  assert.equal(calls[1].body.branch, undefined);
  assert.equal(calls[1].body.message, 'chore: 初始化 SiteForge 仓库');
  assert.ok(calls[1].body.content.length > 0);
});

test('超大文件会被拒绝', async () => {
  const fake = new FakeClient();
  await assert.rejects(
    GitHubClient.prototype.pushSnapshot.call(
      fake, 'o', 'r', 'main',
      [{ path: 'big.bin', buffer: Buffer.alloc(1024) }], 'deploy',
      { maxFileSize: 10, onProgress: () => {} },
    ),
    /超过/,
  );
});
