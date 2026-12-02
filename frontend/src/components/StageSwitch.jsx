import {STAGES} from '../crm.js';

// A switch for a client's board stage, so it can be changed from a reminder
// without opening the board: Interested, Closed or Waste (the board's columns
// after New). The lit segment is the client's stage, and a thumb in the stage's
// colour slides to it. Pressing another segment moves the client there; pressing
// the lit one sends it back to New.
const CHOICES=STAGES.filter(stage=>stage.key!=='new');
export default function StageSwitch({stage,onChange,busy=false,label='Board stage',compact=false}){
  const at=CHOICES.findIndex(choice=>choice.key===stage);
  const on=CHOICES[at];
  return <div className={'crm-switch'+(compact?' compact':'')+(at<0?' is-new':'')+(busy?' busy':'')} role="group" aria-label={label+': '+(on?.label??'New')}
    style={{'--at':Math.max(at,0),'--on':on?.color??'transparent'}} data-stage={stage}>
    <span className="crm-switch-thumb" aria-hidden="true"/>
    {CHOICES.map(choice=><button key={choice.key} type="button" aria-pressed={stage===choice.key} disabled={busy}
      title={stage===choice.key?'Back to New':'Move to '+choice.label} onClick={()=>onChange(stage===choice.key?'new':choice.key)}>
      <i aria-hidden="true" style={{background:choice.color}}/>{choice.label}</button>)}
  </div>;
}
