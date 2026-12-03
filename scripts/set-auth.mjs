import { randomBytes, scryptSync } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../private/', import.meta.url));
const destination = join(directory, 'auth.json');

function saveCredential() {
  const flags = process.argv.slice(2);
  if (flags.length > 1 || (flags.length === 1 && flags[0] !== '--replace')) {
    throw new Error('옵션은 --replace만 사용할 수 있습니다.');
  }

  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('표준 입력으로 username과 password가 포함된 JSON을 입력하세요.');
  }

  const { username, password } = input ?? {};
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
    throw new Error('아이디와 비밀번호를 모두 입력하세요.');
  }
  if (username.length > 128 || new URLSearchParams({ username, password }).toString().length > 4096) {
    throw new Error('아이디 또는 비밀번호가 너무 깁니다.');
  }

  const salt = randomBytes(16);
  const digest = scryptSync(password, salt, 64);
  const payload = JSON.stringify({ username, salt: salt.toString('hex'), digest: digest.toString('hex') }) + '\n';
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });

  if (flags[0] === '--replace') {
    const temporary = join(directory, `auth-${randomBytes(8).toString('hex')}.tmp`);
    writeFileSync(temporary, payload, { flag: 'wx', mode: 0o600 });
    try {
      renameSync(temporary, destination);
    } finally {
      rmSync(temporary, { force: true });
    }
  } else {
    writeFileSync(destination, payload, { flag: 'wx', mode: 0o600 });
  }
}

try {
  saveCredential();
  console.log('로그인 시크릿을 저장했습니다.');
} catch (error) {
  if (error.code === 'EEXIST') {
    console.error('기존 로그인 시크릿이 있습니다. 변경하려면 --replace를 사용하세요.');
  } else if (error.code) {
    console.error('로그인 시크릿을 저장하지 못했습니다.');
  } else {
    console.error(error.message);
  }
  process.exitCode = 1;
}
