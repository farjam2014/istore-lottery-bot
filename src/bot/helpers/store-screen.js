export async function renderStorePhoto(ctx,fileId,caption,keyboard,{initial=false}={}){
  if(!fileId)throw new Error('پوستر اصلی فروشگاه ثبت نشده است.');
  const replyMarkup=keyboard?.reply_markup??keyboard;
  const message=ctx.callbackQuery?.message;
  if(message?.photo?.length){
    try{return await ctx.editMessageMedia({type:'photo',media:fileId,caption:String(caption??'').slice(0,1024)},{reply_markup:replyMarkup});}
    catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;throw error;}
  }
  if(message&&!initial)throw new Error('پیام فروشگاه تصویری نیست؛ برای حفظ شناسه پیام، فروشگاه را دوباره از منوی اصلی باز کنید.');
  return ctx.replyWithPhoto(fileId,{caption:String(caption??'').slice(0,1024),reply_markup:replyMarkup});
}
