"use strict";
// Free web shell only. This contains no reward, account or wallet logic.
// An unsupported or unavailable cache must never block Classic play.
if(location.protocol!=="file:"&&window.isSecureContext&&"serviceWorker" in navigator){
 navigator.serviceWorker.register(new URL("sw.js",location.href),{scope:"./",updateViaCache:"none"}).catch(()=>{});
}
