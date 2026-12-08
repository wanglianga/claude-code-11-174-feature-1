
const el=id=>document.getElementById(id);
el('app').innerHTML=`<h1>研究工作台</h1><label>项目 <select id=project><option>研究甲</option><option>研究乙</option><option>研究甲（仅查看）</option></select></label>
 <label>参与者 <select id=person><option>R17</option><option>R28</option></select></label>
 <p id=session></p><p id=consent></p>
 <button id=open>打开导出窗</button><button id=revoke>撤回 R17 导出许可</button>
 <section id=panel hidden><button id=make>下载笔记</button><button id=prepare>重新准备当前文件</button>
 <button id=close>关闭导出窗</button></section>
 <output id=result></output>`;
let withdrawn=false,version=0,blobUrl=null;
const extant=new Set();
const person=()=>el('person').value;
const roles={'研究甲':'alpha','研究乙':'beta','研究甲（仅查看）':'alpha-reader'};
const matches=id=>id==='R17'?el('project').value!=='研究乙':el('project').value==='研究乙';
const allowed=id=>(id!=='R17'||!withdrawn)&&el('project').value!=='研究甲（仅查看）';
async function login(){
 const response=await fetch('/sample-session',{method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({role:roles[el('project').value]})});
 if(!response.ok)throw Error('无法建立样例会话');
 await response.json();
 el('project').dataset.session=el('project').value;
}
function drop(url){URL.revokeObjectURL(url);extant.delete(url);}
function reset(){for(const url of extant)drop(url);blobUrl=null;}
function show(){
 const id=person();el('session').textContent=matches(id)?id+' · 预约已确认 · 已参加 · 笔记保留':'非本项目';
 el('consent').textContent=matches(id)?(allowed(id)?'导出已许可':
   withdrawn?'导出许可已撤回':'当前账号无导出权限'):'';
}
function status(s){el('result').textContent=s;}
el('open').onclick=()=>{
 const id=person();
 if(!matches(id)){status('非本项目');return;}
 el('panel').hidden=false;status('导出窗已打开');
};
function switchContext(){el('panel').hidden=true;version+=1;reset();show();}
el('project').onchange=async()=>{switchContext();el('open').disabled=true;try{await login();}finally{el('open').disabled=false;}};
el('person').onchange=switchContext;
el('close').onclick=()=>{el('panel').hidden=true;status('导出窗已关闭');};
el('revoke').onclick=async()=>{
 const response=await fetch('/withdraw',{method:'POST'});
 if(!response.ok){status('无权撤回');return;}
 withdrawn=true;version+=1;show();
};
async function download(force){
 const id=person();
 if(!matches(id)){status('非本项目');return;}
 if(!allowed(id)){status(el('consent').textContent);return;}
 const epoch=version;status('正在准备 '+id);
 let url=blobUrl;
 if(!url||force){
   const response=await fetch(id==='R17'?'/notes.txt':'/r28.txt');
   if(!response.ok){status('服务拒绝导出');return;}
   const file=await response.blob();
   
   if(blobUrl)drop(blobUrl);
   url=URL.createObjectURL(file);extant.add(url);
   if(false)blobUrl=url;
 }
 const a=document.createElement('a');a.href=url;a.download=id+'.txt';a.click();status(id+' 已生成');
 
}
el('make').onclick=()=>download(false);el('prepare').onclick=()=>download(true);
await login();show();el('project').dataset.ready='yes';
