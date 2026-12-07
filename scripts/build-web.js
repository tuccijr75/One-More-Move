"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.resolve(__dirname, "..");
// Public build is always free Classic. The paid-only additions are marked
// in the ONE canonical app/index.html; there is no second engine or HTML copy.
const FREE_FILES = Object.freeze(["index.html","style.css","grid.js","ai.js","config.js","generation.js","movement.js","progression.js","state.js","storage.js","presentation.js","game.js","touch-controls.js","web-offline.js"]);
function list(dir, prefix = "") {
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, "en"))
    .flatMap(entry => {
      const relative = path.join(prefix, entry.name);
      if (entry.isSymbolicLink()) throw new Error("Symlink is not a release asset: " + relative);
      if (entry.isDirectory()) return list(path.join(dir, entry.name), relative);
      if (!entry.isFile()) throw new Error("Unsupported asset: " + relative);
      return [relative];
    });
}
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function sourceBytes(root,name) {
  const file=path.join(root,name.startsWith("rewards/")?name:"app/"+name);
  if (!fs.lstatSync(file).isFile()) throw new Error("Not a regular source file: " + name);
  return fs.readFileSync(file);
}
function exactlyOnce(text,from,to){
  if(text.split(from).length!==2)throw Error("Missing or duplicated HTML profile anchor: "+from);
  return text.replace(from,to)
}
function webIndex(root,paidFixture=false){
  let html=sourceBytes(root,"index.html").toString("utf8");
  const block=/^[ \t]*<!-- omm:paid -->\r?\n([\s\S]*?)^[ \t]*<!-- \/omm:paid -->\r?\n/gm;
  const blocks=[...html.matchAll(block)];
  if(blocks.length!==5)throw Error("Unexpected paid-only HTML blocks");
  html=html.replace(block,(_,content)=>paidFixture?content:"");
  html=exactlyOnce(html,"    <!-- omm:web-offline -->",'    <script src="web-offline.js"></script>');
  if(!paidFixture){
    html=exactlyOnce(html,'class="touch-actions omm-reward-actions"','class="touch-actions"');
    // Prevent a new paid control or script outside the declared sections
    // from silently entering the free distribution.
    if(/omm:paid|omm-open-(?:ascension|rewards)|omm-reward-|reward-entry|rewards\.js|\brewards\/|\bAscension\b|Reward Store|Move Credits/i.test(html))throw Error("Paid-only markup in free web");
  }
  return Buffer.from(html);
}
function freeAssets(root){
  const names=[...FREE_FILES,...list(path.join(root,"app/assets"),"assets").map(n=>n.split(path.sep).join("/"))];
  return new Map(names.map(name=>[name,name==="index.html"?webIndex(root):sourceBytes(root,name)]));
}
function assembleShell(root,assets){
  const output=new Map(assets);
  const manifest={schema:1,files:Object.fromEntries([...assets].map(([name,bytes])=>[name,hash(bytes)]))};
  // Service worker is generated from the exact source and asset digests.
  // Exclude sw.js itself from its precache list to avoid a circular digest.
  const workerSource=sourceBytes(root,"offline-worker.js").toString("utf8");
  const shellFiles=JSON.stringify(manifest.files),version=hash(Buffer.from(workerSource+"\0"+shellFiles));
  const worker=Buffer.from('"use strict";\nconst OMM_SHELL_VERSION='+JSON.stringify(version)+';\nconst OMM_SHELL_FILES='+shellFiles+';\n'+workerSource);
  manifest.files["sw.js"]=hash(worker);output.set("sw.js",worker);
  output.set("build-manifest.json",Buffer.from(JSON.stringify(manifest,null,2)+"\n"));
  return output
}
function writeShell(target,output){
  for(const [name,bytes] of output){
    const dest=path.join(target,name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,bytes)
  }
}
function verifyShell(target,output){
  const expected=[...output.keys()].sort(),actual=list(target).map(n=>n.split(path.sep).join("/")).sort();
  if(JSON.stringify(expected)!==JSON.stringify(actual))throw Error("Unexpected or missing web files");
  for(const [name,bytes] of output)if(!fs.readFileSync(path.join(target,name)).equals(bytes))throw Error("Web parity mismatch: "+name);
  return expected.length
}
function main(){
  // No public paid-web flag or environment switch. The release target
  // cannot be redirected to a fixture, even by stale build arguments.
  if(process.argv.slice(2).some(x=>x!=="--check"))throw Error("Free web build accepts only --check");
  const target=path.join(root,"dist/web"),output=assembleShell(root,freeAssets(root));
  if(!process.argv.includes("--check")){
    fs.rmSync(target,{recursive:true,force:true});fs.mkdirSync(target,{recursive:true});writeShell(target,output)
  }
  console.log("Free web distribution parity verified: "+verifyShell(target,output)+" files.");
}
if(require.main===module)main();
module.exports=Object.freeze({FREE_FILES,sourceBytes,webIndex,freeAssets,assembleShell,writeShell,verifyShell});
