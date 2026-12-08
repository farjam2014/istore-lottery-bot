import {createCipheriv,createDecipheriv,createHmac,hkdfSync,randomBytes} from 'node:crypto';

const KEY_HEX=/^[a-f0-9]{64}$/i;
const VERSION=1;
const IV_BYTES=12;
const TAG_BYTES=16;
const ID_BYTES=10;

function keyBuffer(value){
  if(Buffer.isBuffer(value)){
    if(value.length!==32)throw new Error('National-ID encryption key must be exactly 32 bytes.');
    return value;
  }
  const raw=String(value??'').trim();
  if(!KEY_HEX.test(raw))throw new Error('PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY must be 64 hexadecimal characters (32 bytes).');
  return Buffer.from(raw,'hex');
}

export function loadNationalIdEncryptionKey(env=process.env){
  const key=keyBuffer(env.PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY);
  const drawKeys=[];
  if(KEY_HEX.test(String(env.DRAW_SEED_ENCRYPTION_KEY??'')))drawKeys.push(Buffer.from(env.DRAW_SEED_ENCRYPTION_KEY,'hex'));
  const ringRaw=String(env.DRAW_SEED_ENCRYPTION_KEYS??'').trim();
  if(ringRaw){
    let ring;
    try{ring=JSON.parse(ringRaw);}catch{throw new Error('DRAW_SEED_ENCRYPTION_KEYS must be valid JSON before participant encryption can be used.');}
    if(!ring||typeof ring!=='object'||Array.isArray(ring))throw new Error('DRAW_SEED_ENCRYPTION_KEYS must be a key-ID to key-value object.');
    for(const value of Object.values(ring))if(KEY_HEX.test(String(value??'')))drawKeys.push(Buffer.from(value,'hex'));
  }
  if(drawKeys.some(drawKey=>drawKey.equals(key)))throw new Error('Participant national-ID encryption key must be independent from every draw-seed encryption key.');
  return key;
}

function resolveKey(key){return key===undefined?loadNationalIdEncryptionKey():keyBuffer(key);}
function lookupKey(masterKey){
  return Buffer.from(hkdfSync('sha256',masterKey,Buffer.from('ustore-participant-national-id-v1'),Buffer.from('lookup-hmac-sha256'),32));
}

export function encryptNationalId(value,key){
  const nationalId=String(value??'');
  if(!/^\d{10}$/.test(nationalId))throw new TypeError('A normalized 10-digit national ID is required for encryption.');
  const nonce=randomBytes(IV_BYTES);
  const cipher=createCipheriv('aes-256-gcm',resolveKey(key),nonce);
  const encrypted=Buffer.concat([cipher.update(nationalId,'utf8'),cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]),nonce,cipher.getAuthTag(),encrypted]);
}

export function decryptNationalId(value,key){
  const payload=Buffer.isBuffer(value)?value:Buffer.from(String(value??''),'base64');
  if(payload.length!==1+IV_BYTES+TAG_BYTES+ID_BYTES||payload[0]!==VERSION)throw new Error('Stored national-ID ciphertext is invalid or uses an unsupported version.');
  try{
    const nonce=payload.subarray(1,1+IV_BYTES);
    const tag=payload.subarray(1+IV_BYTES,1+IV_BYTES+TAG_BYTES);
    const encrypted=payload.subarray(1+IV_BYTES+TAG_BYTES);
    const decipher=createDecipheriv('aes-256-gcm',resolveKey(key),nonce);
    decipher.setAuthTag(tag);
    const plain=Buffer.concat([decipher.update(encrypted),decipher.final()]).toString('utf8');
    if(!/^\d{10}$/.test(plain))throw new Error('invalid plaintext format');
    return plain;
  }catch{
    throw new Error('Stored national ID could not be decrypted. Verify the dedicated participant key and its protected backup.');
  }
}

export function hashNationalId(value,key){
  const nationalId=String(value??'');
  if(!/^\d{10}$/.test(nationalId))throw new TypeError('A normalized 10-digit national ID is required for lookup hashing.');
  return createHmac('sha256',lookupKey(resolveKey(key))).update(nationalId,'utf8').digest('hex');
}
