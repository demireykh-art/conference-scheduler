/**
 * 파일 업로드 (codebase: speaker) — Storage 직접 쓰기 대신 서버가 권한·형식·용량·개수를 확인하고 저장한다.
 *   uploadSpeakerPhoto : 관리자·편집자만. speakerPhotos/<speakerId>.<ext>
 *   uploadTripFile     : 연자 제출 화면(로그인 없음). 열려 있는 행사 + 등록된 연자만. tripUploads/<임의값>/<종류>.<ext>
 * 형식은 보낸 쪽이 적은 값이 아니라 파일 앞부분으로 판별한다.
 */
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const crypto = require('crypto');

const BUCKET = 'conference-scheduler-a5656.firebasestorage.app';
const ID = /^[A-Za-z0-9_-]{4,80}$/;
const KIND = /^(ticket|cv|lec\d{1,2}_abstract)$/;
const PHOTO_MAX = 5 * 1024 * 1024, TRIP_MAX = 10 * 1024 * 1024;
const LIMIT = { pair: 30, ip: 60, total: 500 };   // 하루 업로드 개수

function sniff(b) {
  const a = (s, e) => b.toString('latin1', s, e);
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', type: 'image/jpeg' };
  if (a(0, 8) === '\x89PNG\r\n\x1a\n') return { ext: 'png', type: 'image/png' };
  if (a(0, 4) === 'RIFF' && a(8, 12) === 'WEBP') return { ext: 'webp', type: 'image/webp' };
  if (a(0, 6) === 'GIF87a' || a(0, 6) === 'GIF89a') return { ext: 'gif', type: 'image/gif' };
  if (a(4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1)$/.test(a(8, 12))) return { ext: 'heic', type: 'image/heic' };
  if (a(0, 5) === '%PDF-') return { ext: 'pdf', type: 'application/pdf' };
  return null;
}

function decode(raw, max, allow) {
  if (typeof raw !== 'string' || !raw) throw new HttpsError('invalid-argument', '파일이 없습니다.');
  if (raw.length > Math.ceil(max / 3) * 4 + 4) throw new HttpsError('invalid-argument', `파일이 너무 큽니다(최대 ${max / 1048576}MB).`);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new HttpsError('invalid-argument', '파일을 읽을 수 없습니다.');
  const buf = Buffer.from(raw, 'base64');
  if (buf.length > max) throw new HttpsError('invalid-argument', `파일이 너무 큽니다(최대 ${max / 1048576}MB).`);
  const kind = sniff(buf);
  if (!kind || !allow.includes(kind.ext)) throw new HttpsError('invalid-argument', '허용되지 않는 파일 형식입니다.');
  return { buf, kind };
}

async function save(bucket, path, buf, type, cacheControl) {
  const token = crypto.randomUUID();
  await bucket.file(path).save(buf, { resumable: false, contentType: type, metadata: { cacheControl, metadata: { firebaseStorageDownloadTokens: token } } });
  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
}

async function take(db, path, max) {
  const r = await db.ref(path).transaction(n => ((n || 0) >= max ? undefined : (n || 0) + 1));
  if (!r.committed) throw new HttpsError('resource-exhausted', '오늘 업로드할 수 있는 파일 수를 넘었습니다. 학회 사무국에 문의해 주세요.');
  return r.snapshot.val();
}

async function speakerPhoto({ db, bucket }, auth, data) {
  const role = auth && auth.uid ? (await db.ref(`/users/${auth.uid}/role`).once('value')).val() : null;
  if (role !== 'admin' && role !== 'editor') throw new HttpsError('permission-denied', '승인된 편집자만 사진을 올릴 수 있습니다.');
  const sid = String((data && data.speakerId) || '');
  if (!ID.test(sid)) throw new HttpsError('invalid-argument', '연자 정보가 올바르지 않습니다.');
  const { buf, kind } = decode(data.file, PHOTO_MAX, ['jpg', 'png', 'webp']);
  return { url: await save(bucket, `speakerPhotos/${sid}.${kind.ext}`, buf, kind.type, 'public, max-age=31536000, immutable') };
}

async function tripFile({ db, bucket, now = Date.now() }, ip, data) {
  const d = data || {}, cid = String(d.confId || ''), sid = String(d.speakerId || ''), name = String(d.kind || '');
  if (!ID.test(cid) || !ID.test(sid) || !KIND.test(name)) throw new HttpsError('invalid-argument', '제출 정보가 올바르지 않습니다.');
  const { buf, kind } = decode(d.file, TRIP_MAX, ['jpg', 'png', 'webp', 'gif', 'heic', 'pdf']);
  const [title, locked, spk] = await Promise.all([`/adminConferences/${cid}/title`, `/adminConferences/${cid}/submitLocked`, `/adminSpeakers/${sid}/nameKo`]
    .map(p => db.ref(p).once('value').then(s => s.val())));
  const known = spk || (await db.ref(`/adminSpeakers/${sid}/nameEn`).once('value')).val();
  if (!title || !known) throw new HttpsError('not-found', '행사 또는 연자를 찾을 수 없습니다.');
  if (locked === true) throw new HttpsError('failed-precondition', '제출이 마감되었습니다.');
  const day = t => new Date(t).toISOString().slice(0, 10), base = `/uploadQuota/${day(now)}`;
  const who = crypto.createHash('sha256').update(day(now) + '|' + (ip || '')).digest('hex').slice(0, 24);
  await take(db, `${base}/ip/${who}`, LIMIT.ip);
  await take(db, `${base}/pair/${cid}__${sid}`, LIMIT.pair);
  const n = await take(db, `${base}/total`, LIMIT.total);
  if (n === 1) await Promise.all([2, 3, 4, 5, 6, 7].map(i => db.ref(`/uploadQuota/${day(now - i * 86400e3)}`).remove()));   // 지난 집계 정리
  return { url: await save(bucket, `tripUploads/${crypto.randomUUID()}/${name}.${kind.ext}`, buf, kind.type, 'private, max-age=3600') };
}

const env = () => ({ db: admin.database(), bucket: admin.storage().bucket(BUCKET) });
const OPT = { region: 'asia-northeast3', timeoutSeconds: 60, memory: '512MiB', concurrency: 8, maxInstances: 5 };
exports.uploadSpeakerPhoto = onCall(OPT, r => speakerPhoto(env(), r.auth, r.data));
exports.uploadTripFile = onCall(OPT, r => tripFile(env(), r.rawRequest.ip, r.data));
exports._test = { sniff, decode, speakerPhoto, tripFile, LIMIT };
