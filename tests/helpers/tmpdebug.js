const {spawn,execFileSync}=require('child_process');
const run=(args,n)=>new Promise(r=>{const c=spawn('ffmpeg',['-hide_banner','-nostdin',...args],{windowsHide:true,stdio:['ignore','pipe','pipe',...Array(n).fill('pipe')]});let log='',got={};c.stderr.on('data',d=>log+=d);c.stdio.forEach((s,i)=>{if(i&&i!==2){got[i]=0;s.on('data',d=>got[i]+=d.length);s.on('error',e=>got[i]+=' '+e.message)}});c.on('close',code=>r({code,got,log}))});
(async()=>{execFileSync('ffmpeg',['-nostdin','-loglevel','error','-y','-f','lavfi','-i','testsrc2=s=320x180:rate=30','-t','11','-g','250','-pix_fmt','yuv420p','t.mp4']);
const pgm=['-an','-sn','-dn','-f','image2pipe','-c:v','pgm'];
const show=(n,x)=>console.log('DBG',n,x.code,JSON.stringify(x.got),'\n'+x.log.split('\n').filter(l=>!/ n: | color_range/.test(l)).slice(-25).join('\n'));
const g=(o)=>["-filter_complex","[0:v:0]split=2[ia][ib];[ia]select='not(mod(n,60))',showinfo@a[oa];[ib]fps=2,showinfo@b[ob]"];
show('two pipes',await run(['-loglevel','info','-threads','1','-i','t.mp4',...g(),'-map','[oa]','-fps_mode','passthrough',...pgm,'pipe:1','-map','[ob]',...pgm,'pipe:3'],1));
show('graph threads',await run(['-loglevel','info','-filter_complex_threads','1','-threads','1','-i','t.mp4',...g(),'-map','[oa]','-fps_mode','passthrough',...pgm,'pipe:1','-map','[ob]',...pgm,'-f','null','-'],1));
const {lookThrough}=require('../../src/core/clips');const x=await lookThrough('ffmpeg','t.mp4',12);console.log('DBG',x.shots.map(s=>s?.length),x.timeline.slice(0,4));
})()
