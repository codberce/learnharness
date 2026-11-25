const fs=require("node:fs"),path=require("node:path"),asar=require("@electron/asar");
(async()=>{const archive=path.resolve(process.argv[2]),scratch=path.resolve(process.argv[3]);
asar.extractAll(archive,scratch);fs.copyFileSync(path.join(__dirname,"../electron/main.cjs"),path.join(scratch,"electron/main.cjs"));
const next=archive+".new";await asar.createPackage(scratch,next);fs.renameSync(next,archive);asar.uncache(archive);
const main=asar.extractFile(archive,"electron/main.cjs").toString();if(!main.includes("publishRemoteHost")||!main.includes("--remote-host"))throw Error("Remote shell not packaged");
console.log("Remote background host shell packaged.");})().catch(e=>{console.error(e);process.exit(1)});
