import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const changes = git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--',
  'src', 'src-tauri', 'scripts', 'docs', '.github', 'package*.json', '*.config.*', 'tsconfig*.json')
  .split('\0').filter(Boolean);
if (changes.length) {
  console.error('发布前请核对尚未提交的源码与配置。此检查不会暂存或提交文件。');
  console.error(changes.join('\n'));
  process.exitCode = 1;
}
