import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  BOT_TOKEN: z.string().min(20),
  BOT_ADMIN_IDS: z.string().default(''),
  MYSQL_HOST: z.string().min(1),
  MYSQL_PORT: z.coerce.number().int().positive().default(3306),
  MYSQL_DATABASE: z.string().regex(/^[A-Za-z0-9_]+$/),
  MYSQL_USER: z.string().min(1),
  MYSQL_PASSWORD: z.string(),
  MYSQL_MIGRATION_USER: z.string().min(1).optional(),
  MYSQL_MIGRATION_PASSWORD: z.string().min(1).optional(),
  MYSQL_POOL_SIZE: z.coerce.number().int().min(1).max(50).default(10),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Destructive retention cleanup stays disabled until the business/legal policy is approved.
  RETENTION_CLEANUP_ENABLED: z.enum(['true','false']).default('false').transform(value=>value==='true'),
  DRAW_SEED_ENCRYPTION_KEYS: z.string().optional(),
  DRAW_SEED_ENCRYPTION_KEY: z.string().optional(),
  DRAW_SEED_ACTIVE_KEY_ID: z.string().optional(),
  PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
}).superRefine((value,ctx)=>{
  if(value.NODE_ENV==='production'){
    const participantKey=value.PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY;
    if(!participantKey)ctx.addIssue({code:'custom',path:['PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY'],message:'A dedicated 32-byte participant national-ID encryption key is required in production.'});
    const drawKeys=[];
    if(value.DRAW_SEED_ENCRYPTION_KEY)drawKeys.push(value.DRAW_SEED_ENCRYPTION_KEY);
    if(value.DRAW_SEED_ENCRYPTION_KEYS){try{const ring=JSON.parse(value.DRAW_SEED_ENCRYPTION_KEYS);if(ring&&typeof ring==='object'&&!Array.isArray(ring))drawKeys.push(...Object.values(ring));}catch{}}
    if(participantKey&&drawKeys.includes(participantKey))ctx.addIssue({code:'custom',path:['PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY'],message:'The participant national-ID key must not reuse any draw-seed encryption key.'});
    const adminIds=value.BOT_ADMIN_IDS.split(',').map(id=>id.trim()).filter(Boolean);
    if(!adminIds.length)ctx.addIssue({code:'custom',path:['BOT_ADMIN_IDS'],message:'At least one production super-admin Telegram ID is required.'});
    if(adminIds.some(id=>!/^\d{5,20}$/.test(id)))ctx.addIssue({code:'custom',path:['BOT_ADMIN_IDS'],message:'Production super-admin IDs must be numeric Telegram IDs (5–20 digits).'});
    if(!value.MYSQL_PASSWORD)ctx.addIssue({code:'custom',path:['MYSQL_PASSWORD'],message:'A non-empty MySQL password is required in production.'});
  }
});

export function parseEnvironment(environment) {
  return envSchema.safeParse(environment);
}
