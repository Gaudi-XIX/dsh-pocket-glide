import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';

const appData = process.env.APPDATA || '';
const cookiePath = path.join(appData, '@deepseek-ai', 'dsh-desktop', 'Network', 'Cookies');

if (!fs.existsSync(cookiePath)) {
  console.log('[cookie-clean] Cookie 罐文件不存在，跳过');
  process.exit(0);
}

try {
  const db = new DatabaseSync(cookiePath);
  const stmt = db.prepare("DELETE FROM cookies WHERE host_key='127.0.0.1' AND name LIKE 'dsh-auth-%'");
  const info = stmt.run();
  db.close();
  console.log('[cookie-clean] 已清理 ' + info.changes + ' 枚累积的 dsh-auth-* 鉴权 cookies');
} catch (err) {
  console.error('[cookie-clean] 清理异常: ' + (err ? err.message : String(err)));
  process.exit(1);
}
