// Source-owned template. build-web.js prefixes the exact shell asset hashes
// and a version digest. Never caches credentials, API data, or other apps.
const scope=new URL(self.registration.scope);
const prefix="omm-shell-v1:"+scope.href+":",name=prefix+OMM_SHELL_VERSION;
const assets=new Map(Object.entries(OMM_SHELL_FILES).map(([file,digest])=>[new URL(file,scope).href,digest]));
const index=new URL("index.html",scope).href;
const sha=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
async function exactResponse(url,digest){
 const response=await fetch(url,{cache:"no-store",credentials:"omit",redirect:"error"});
 if(!response.ok||response.status!==200||await sha(await response.clone().arrayBuffer())!==digest)throw Error("OMM_SHELL_INTEGRITY");
 return response
}
self.addEventListener("install",event=>{
 event.waitUntil((async()=>{
  // Fetch immutable candidate bytes; never allow a mixed non-atomic upload.
  // No skipWaiting: existing controlled documents retain their entire shell.
  const existed=await caches.has(name),cache=await caches.open(name);
  try{
   for(const [url,digest] of assets){
    await cache.put(url,await exactResponse(url,digest));
   }
  }catch(e){if(!existed)await caches.delete(name);throw e}
 })())
});
self.addEventListener("activate",event=>{
 // Activation occurs only when the prior worker has no controlled clients.
 // No clients.claim(): the first uncontrolled visit is not switched mid-run.
 event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith(prefix)&&key!==name)await caches.delete(key)})())
});
self.addEventListener("fetch",event=>{
 const request=event.request;if(request.method!=="GET")return;
 const url=new URL(request.url);if(url.origin!==scope.origin)return;
 const key=request.mode==="navigate"&&(url.pathname===scope.pathname||url.pathname===new URL(index).pathname)?index:url.href;
 if(!assets.has(key))return;
 // Repair an evicted entry only from exact bytes of this generation.
 // Never mix a newer upload into an older controlled document.
 event.respondWith((async()=>{
  try{
   const cache=await caches.open(name),saved=await cache.match(key);
   if(saved)return saved;
   const response=await exactResponse(key,assets.get(key));await cache.put(key,response.clone());return response
  }catch{return Response.error()}
 })())
});
