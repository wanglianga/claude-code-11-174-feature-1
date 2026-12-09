
const el=id=>document.getElementById(id);
el('app').innerHTML=`<h1>访谈原型与回放</h1><p id=order></p><button id=accessory>配件</button><button id=back>返回目录</button>
 <button id=model>选择 M17</button><button id=evening>改为晚间</button><button id=leave>退出采集</button>
 <section id=prototype aria-label=原型画面></section>
 <button id=fresh>回放本轮</button><button id=old>加载旧会次</button>
 <input id=step type=number aria-label=动作><button id=jump>跳转</button><p id=scene></p>
 <button id=replay-write>回放中改为上午</button><p id=replay-count></p><output id=output></output><ol id=journal></ol>
 <label>主持提示 <input id=hint></label><label>本人解释 <input id=explanation></label>
 <button id=annotations>记录说明</button><ul id=comments></ul>`;
let order='上午', model='', current='目录', recording=true, archive=false, actions;
const snapshots=[];
function paint(panel=el('prototype'),state={current,model,order}){
 const title=document.createElement('h2'),content=document.createElement('p');
 title.textContent=state.current;
 content.textContent=state.current==='配件'?'配件商品 · 保护套':state.current==='目录'?'产品目录 · M17 可选':'订单 · '+state.model+' · '+state.order;
 panel.replaceChildren(title,content);
}
function record(text){
 if(!recording)return;
 snapshots.push({current,model,order});
 const li=document.createElement('li');li.textContent=text;el('journal').append(li);
}
function setPreference(value){order=value;el('order').textContent=order;paint();record('偏好 · '+order);}
el('order').textContent=order;paint();
el('accessory').onclick=()=>{current='配件';paint();record('误入配件');};
el('back').onclick=()=>{current='目录';paint();record('返回目录');};
el('model').onclick=()=>{if(current==='目录'){model='M17';current='订单';paint();record('选择 · '+model);}};
el('evening').onclick=()=>setPreference('晚间');
el('leave').onclick=()=>{record('退出');recording=false;};
el('annotations').onclick=()=>{
 if(!recording)return;
 for(const [field,role] of [['hint','主持'],['explanation','本人']]){
   const value=el(field).value;if(!value)continue;
   const li=document.createElement('li');li.textContent=role+' · '+value;el('comments').append(li);
 }
};
el('fresh').onclick=()=>{archive=false;el('scene').textContent='本轮会次等待跳转';};
el('old').onclick=()=>{archive=true;el('scene').textContent='旧会次等待跳转';};
async function historical(n){actions??=await(await fetch('/session.json')).json();return [actions[n-1].state,0];}
el('jump').onclick=async()=>{
 const n=Number(el('step').value);
 if(!archive){const state=snapshots[n-1];if(state)paint(el('scene'),state);return;}
 const [state,steps]=await historical(n);el('scene').textContent=n+' | '+state;el('replay-count').textContent=steps;
};
el('replay-write').onclick=()=>setPreference('上午');
