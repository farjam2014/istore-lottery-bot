const SAFE_ERROR_CODE=/^(?:ER_[A-Z0-9_]{1,56}|PROTOCOL_[A-Z0-9_]{1,48}|ERR_[A-Z0-9_]{1,48}|E[A-Z0-9_]{1,56})$/;

export function safeErrorCode(error){
  const code=error?.code??error?.cause?.code;
  if(typeof code==='string'&&code.length<=64&&SAFE_ERROR_CODE.test(code))return code;
  const telegramCode=error?.response?.error_code;
  if(Number.isInteger(telegramCode)&&telegramCode>=400&&telegramCode<=599)return `TELEGRAM_HTTP_${telegramCode}`;
  return 'UNCLASSIFIED';
}
