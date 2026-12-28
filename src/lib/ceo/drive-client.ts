import {createHash,randomUUID} from 'node:crypto';

export type DriveMetadata={id:string;name:string;mimeType:string;parents?:string[];webViewLink?:string;md5Checksum?:string;shared?:boolean;capabilities?:{canShare?:boolean};permissions?:{type:string;role:string}[]};
export type DriveSettings={clientId:string;clientSecret:string;refreshToken:string;folderId:string;indexId:string;markdownIndexId?:string};
export class DriveFailure extends Error {
 constructor(public readonly code:string,public readonly retryable=false){super(code);}
}
const id=(value:string)=>{if(!/^[A-Za-z0-9_-]{10,200}$/.test(value))throw new DriveFailure('DRIVE_INVALID_ID');return value;};
const hash=(text:string)=>createHash('md5').update(text).digest('hex');
export function assertPrivateDriveFile(meta:DriveMetadata,parent?:string){
 if(meta.shared!==false||meta.capabilities?.canShare!==true||meta.permissions?.length!==1||meta.permissions[0].type!=='user'||meta.permissions[0].role!=='owner')throw new DriveFailure('DRIVE_PRIVATE_ACCESS_NOT_VERIFIED');
 if(parent&&!meta.parents?.includes(parent))throw new DriveFailure('DRIVE_DESTINATION_MISMATCH');
}
/** Server-only, selected-file OAuth. No browser cookies or ChatGPT connector credentials. */
export class PrivateDriveClient {
 private token='';
 constructor(readonly settings:DriveSettings,private readonly request:typeof fetch=fetch){id(settings.folderId);id(settings.indexId);if(!settings.clientId||!settings.clientSecret||!settings.refreshToken)throw new DriveFailure('DRIVE_AUTH_NOT_CONFIGURED');}
 private async authorize(){
  if(this.token)return;
  const response=await this.request('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:this.settings.clientId,client_secret:this.settings.clientSecret,refresh_token:this.settings.refreshToken,grant_type:'refresh_token'}),signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new DriveFailure('DRIVE_TOKEN_REFRESH_FAILED',response.status===429||response.status>=500);
  const token=await response.json();
  if(typeof token.access_token!=='string'||token.scope!=='https://www.googleapis.com/auth/drive.file')throw new DriveFailure('DRIVE_AUTH_SCOPE_NOT_ALLOWED');
  this.token=token.access_token;
 }
 private async api(path:string,init:RequestInit={}){
  await this.authorize();
  let response:Response;
  try{response=await this.request('https://www.googleapis.com/'+path,{...init,headers:{...init.headers,Authorization:'Bearer '+this.token},signal:AbortSignal.timeout(25000)});}catch{throw new DriveFailure('DRIVE_REQUEST_UNAVAILABLE',true);}
  if(!response.ok)throw new DriveFailure(response.status===412?'DRIVE_INDEX_CONFLICT':'DRIVE_REQUEST_FAILED',response.status===429||response.status>=500||response.status===412);
  return response;
 }
 async metadata(fileId:string):Promise<DriveMetadata>{
  const fields='id,name,mimeType,parents,webViewLink,md5Checksum,shared,capabilities(canShare),permissions(type,role)';
  return (await this.api('drive/v3/files/'+id(fileId)+'?fields='+encodeURIComponent(fields))).json();
 }
 async verifyDestination(){
  const folder=await this.metadata(this.settings.folderId);assertPrivateDriveFile(folder);
  if(folder.mimeType!=='application/vnd.google-apps.folder')throw new DriveFailure('DRIVE_NOT_A_FOLDER');
  const index=await this.metadata(this.settings.indexId);assertPrivateDriveFile(index,this.settings.folderId);
  if(index.mimeType!=='application/json')throw new DriveFailure('DRIVE_INDEX_NOT_JSON');
  if(this.settings.markdownIndexId){const md=await this.metadata(id(this.settings.markdownIndexId));assertPrivateDriveFile(md,this.settings.folderId);if(md.mimeType!=='text/markdown')throw new DriveFailure('DRIVE_MARKDOWN_INDEX_INVALID');}
 }
 async readText(fileId:string,maxBytes=5000000){
  const response=await this.api('drive/v3/files/'+id(fileId)+'?alt=media');
  const text=await response.text();if(Buffer.byteLength(text)>maxBytes)throw new DriveFailure('DRIVE_REPORT_TOO_LARGE');
  return {text,etag:response.headers.get('etag')};
 }
 async uploadImmutable(name:string,mimeType:'application/json'|'text/markdown',text:string){
  if(!/^[A-Za-z0-9_.-]{1,240}$/.test(name)||Buffer.byteLength(text)>2000000)throw new DriveFailure('DRIVE_EXPORT_INVALID');
  const query=new URLSearchParams({q:`'${this.settings.folderId}' in parents and name = '${name}' and trashed = false`,fields:'files(id),nextPageToken',pageSize:'100'});
  const found=await(await this.api('drive/v3/files?'+query)).json();
  if(found.nextPageToken||!Array.isArray(found.files)||found.files.length>1)throw new DriveFailure('DRIVE_DUPLICATE_FILE_AMBIGUOUS');
  let fileId:string;
  if(found.files.length)fileId=found.files[0].id;
  else{
   const boundary='ceo_'+randomUUID(),body=`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({name,mimeType,parents:[this.settings.folderId]})}\r\n--${boundary}\r\nContent-Type: ${mimeType}; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--\r\n`;
   const created=await(await this.api('upload/drive/v3/files?uploadType=multipart&fields=id',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body})).json();fileId=created.id;
  }
  const metadata=await this.metadata(fileId);assertPrivateDriveFile(metadata,this.settings.folderId);
  if(metadata.md5Checksum!==hash(text))throw new DriveFailure('DRIVE_UPLOAD_CHECKSUM_MISMATCH');
  const readback=await this.readText(fileId);if(readback.text!==text)throw new DriveFailure('DRIVE_UPLOAD_READBACK_MISMATCH');
  if(!metadata.webViewLink)throw new DriveFailure('DRIVE_FILE_URL_MISSING');
  return {id:fileId,url:metadata.webViewLink,sha256:createHash('sha256').update(text).digest('hex'),md5:hash(text),verified_at:new Date().toISOString()};
 }
 async findNamed(name:string){
  if(!/^[A-Za-z0-9_.-]{1,240}$/.test(name))throw new DriveFailure('DRIVE_EXPORT_INVALID');
  const query=new URLSearchParams({q:`'${this.settings.folderId}' in parents and name = '${name}' and trashed = false`,fields:'files(id),nextPageToken',pageSize:'100'});
  const result=await(await this.api('drive/v3/files?'+query)).json();
  if(result.nextPageToken||!Array.isArray(result.files)||result.files.length>1)throw new DriveFailure('DRIVE_DUPLICATE_FILE_AMBIGUOUS');
  return result.files[0]?.id as string|undefined;
 }
 async replaceText(fileId:string,text:string,expectedText:string){
  const meta=await this.metadata(fileId);assertPrivateDriveFile(meta,this.settings.folderId);
  if(meta.mimeType!=='application/json'||Buffer.byteLength(text)>4000000)throw new DriveFailure('DRIVE_EXPORT_INVALID');
  const current=await this.readText(fileId);
  if(current.text!==expectedText)throw new DriveFailure('DRIVE_INDEX_CONFLICT',true);
  if(text!==expectedText)await this.api('upload/drive/v3/files/'+id(fileId)+'?uploadType=media',{method:'PATCH',headers:{'Content-Type':'application/json; charset=UTF-8',...(current.etag?{'If-Match':current.etag}:{})},body:text});
  const checked=await this.metadata(fileId);assertPrivateDriveFile(checked,this.settings.folderId);
  if(checked.md5Checksum!==hash(text)||(await this.readText(fileId)).text!==text)throw new DriveFailure('DRIVE_UPLOAD_READBACK_MISMATCH');
  if(!checked.webViewLink)throw new DriveFailure('DRIVE_FILE_URL_MISSING');
  return {id:fileId,url:checked.webViewLink,sha256:createHash('sha256').update(text).digest('hex')};
 }
 async persistentJson(name:string,text:string){
  const found=await this.findNamed(name);
  if(!found)return this.uploadImmutable(name,'application/json',text);
  return this.replaceText(found,text,(await this.readText(found)).text);
 }
 async replaceIndex(text:string,etag:string|null,expectedText:string){
  if(Buffer.byteLength(text)>256000)throw new DriveFailure('DRIVE_INDEX_CAPACITY');
  // Global DB lease is the writer lock. Recheck detects external edits; media If-Match support must not be assumed.
  if((await this.readText(this.settings.indexId,8000000)).text!==expectedText)throw new DriveFailure('DRIVE_INDEX_CONFLICT',true);
  await this.api('upload/drive/v3/files/'+this.settings.indexId+'?uploadType=media',{method:'PATCH',headers:{'Content-Type':'application/json; charset=UTF-8',...(etag?{'If-Match':etag}:{})},body:text});
  const meta=await this.metadata(this.settings.indexId);assertPrivateDriveFile(meta,this.settings.folderId);
  if(meta.md5Checksum!==hash(text)||(await this.readText(this.settings.indexId)).text!==text)throw new DriveFailure('DRIVE_INDEX_READBACK_MISMATCH');
 }
 async replaceMarkdownIndex(text:string){
  const fileId=this.settings.markdownIndexId;if(!fileId)return;
  const meta=await this.metadata(fileId);assertPrivateDriveFile(meta,this.settings.folderId);
  await this.api('upload/drive/v3/files/'+id(fileId)+'?uploadType=media',{method:'PATCH',headers:{'Content-Type':'text/markdown; charset=UTF-8'},body:text});
  const checked=await this.metadata(fileId);assertPrivateDriveFile(checked,this.settings.folderId);
  if(checked.md5Checksum!==hash(text)||(await this.readText(fileId)).text!==text)throw new DriveFailure('DRIVE_MARKDOWN_READBACK_MISMATCH');
 }
}
