"use strict";
// Chromium qualification only. Never write paid assets into dist/web or
// publish them. Reuse the exact canonical paid entry and static builder.
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const builder=require("../scripts/build-web.js");
function rewardFixture(root){
 const target=fs.mkdtempSync(path.join(os.tmpdir(),"omm-reward-shell-"));
 const assets=builder.freeAssets(root);
 assets.set("index.html",builder.webIndex(root,true));
 const paid=JSON.parse(fs.readFileSync(path.join(root,"package.json"),"utf8")).build.files.filter(n=>/^app\/(?:rewards\.js|reward-entry\.(?:js|css))$|^rewards\//.test(n));
 if(paid.length!==9)throw Error("Unexpected paid qualification asset set");
 for(const n of paid){const name=n.replace(/^app\//,"");assets.set(name,builder.sourceBytes(root,name))}
 const output=builder.assembleShell(root,assets);
 builder.writeShell(target,output);builder.verifyShell(target,output);return target
}
module.exports={rewardFixture};
