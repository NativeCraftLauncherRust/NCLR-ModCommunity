export const avatarLimit=150*1024

type Source={image:CanvasImageSource;width:number;height:number;release?:()=>void}
const load=async(file:File):Promise<Source>=>{
  if(typeof createImageBitmap==='function'){
    try {
      const bitmap=await createImageBitmap(file)
      if(bitmap.width&&bitmap.height)return {image:bitmap,width:bitmap.width,height:bitmap.height,release:()=>bitmap.close()}
      bitmap.close()
    } catch { /* Fall back to an image element below. */ }
  }
  const data=await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>typeof reader.result==='string'?resolve(reader.result):reject(new Error('This image could not be read.'))
    reader.onerror=()=>reject(new Error('This image could not be read.'))
    reader.readAsDataURL(file)
  })
  const image=await new Promise<HTMLImageElement>((resolve,reject)=>{
    const node=new Image()
    node.onload=()=>resolve(node)
    node.onerror=()=>reject(new Error('This image could not be read.'))
    node.src=data
  })
  if(!image.naturalWidth||!image.naturalHeight)throw new Error('This image could not be read.')
  return {image,width:image.naturalWidth,height:image.naturalHeight}
}
const render=(image:CanvasImageSource,width:number,height:number)=>{
  const canvas=document.createElement('canvas')
  canvas.width=width;canvas.height=height
  const context=canvas.getContext('2d')
  if(!context)throw new Error('This browser cannot resize images.')
  context.imageSmoothingQuality='high'
  context.fillStyle='#ffffff';context.fillRect(0,0,width,height)
  context.drawImage(image,0,0,width,height)
  return canvas
}
const encode=(canvas:HTMLCanvasElement,type:string,quality:number)=>new Promise<Blob>((resolve,reject)=>{
  canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('This image could not be compressed.')),type,quality)
})
let webp:Promise<boolean>|undefined
const supportsWebP=()=>webp??=new Promise(resolve=>{
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=1
  canvas.toBlob(blob=>resolve(blob?.type==='image/webp'),'image/webp',0.8)
})

export async function compressAvatar(file:File,limit=avatarLimit):Promise<File>{
  if(file.type&&!['image/jpeg','image/png','image/webp'].includes(file.type))
    throw new Error('Use a PNG, JPEG or WebP still image.')
  const {image,width:naturalWidth,height:naturalHeight,release}=await load(file)
  try {
    const longest=Math.max(naturalWidth,naturalHeight)
    const canWebP=await supportsWebP()
    let dimension=Math.min(512,longest),blob:Blob|undefined
    do {
      const scale=dimension/longest
      const width=Math.max(1,Math.round(naturalWidth*scale)),height=Math.max(1,Math.round(naturalHeight*scale))
      const canvas=render(image,width,height)
      for(const quality of [0.86,0.74,0.62,0.5,0.4]){
        if(canWebP){blob=await encode(canvas,'image/webp',quality);if(blob.size<=limit)break}
        blob=await encode(canvas,'image/jpeg',quality)
        if(blob.size<=limit)break
      }
      dimension=Math.round(dimension*0.8)
    } while((!blob||blob.size>limit)&&dimension>=96)
    if(!blob||blob.size>limit)throw new Error('This image is too detailed to compress below 150 KiB.')
    const extension=blob.type==='image/webp'?'webp':'jpg'
    return new File([blob],file.name.replace(/\.[^.]+$/,'')+'.'+extension,{type:blob.type})
  } finally {release?.()}
}
