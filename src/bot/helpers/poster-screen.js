export async function screenWithPoster(ctx,fileId,caption,keyboard){
  const replyMarkup=keyboard?.reply_markup??keyboard,message=ctx.callbackQuery?.message;
  const media={type:'photo',media:fileId,caption:caption??''};
  if(message?.photo?.length){
    try{return await ctx.editMessageMedia(media,{reply_markup:replyMarkup});}
    catch(error){
      if(/message is not modified/i.test(String(error?.message||'')))return;
      try{await ctx.deleteMessage();}catch{try{await ctx.editMessageReplyMarkup({inline_keyboard:[]});}catch{}}
    }
  }else if(message){
    try{await ctx.deleteMessage();}catch{try{await ctx.editMessageReplyMarkup({inline_keyboard:[]});}catch{}}
  }
  return ctx.replyWithPhoto(fileId,{caption:caption??'',reply_markup:replyMarkup});
}
export async function screenWithoutPoster(ctx,text,keyboard,screenReply){
  const message=ctx.callbackQuery?.message;
  if(message?.photo?.length){
    try{await ctx.deleteMessage();}catch{try{await ctx.editMessageReplyMarkup({inline_keyboard:[]});}catch{}}
    return ctx.reply(text,keyboard);
  }
  return screenReply(ctx,text,keyboard);
}
