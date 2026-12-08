import {useCallback,useEffect,useState} from 'react';
import WaitingAlerts from './WaitingAlerts.jsx';
import {authorizedFetch} from '../auth.js';
import {REMINDERS_CHANGED,announceReminders,openReminder,useDueReminders} from '../crm.js';
import {openTask,useNewTasks} from '../tasks.js';
import {openSubscription,useSubscriptionAlerts} from '../subscription-alerts.js';

// The notification bell for the header shown while no WhatsApp inbox is open:
// an account with no number yet (often a new Outsider or Sub-Admin), or whose
// number is connecting or down. Without an inbox there is no live stream, so the
// account's own notices are read from /api/assignment-notices every minute while
// the page is visible. Reminders, tasks and team-chat messages work as in the
// full header. Everything here belongs to the signed-in account alone (the server
// answers per account), so realms never see each other's notifications.
// "A client is waiting for your reply" needs an inbox, so it is not shown here.
const READ_EVERY=60000;
export default function AccountBell({teamChat,superUser=false}){
  const reminders=useDueReminders(),newTasks=useNewTasks();
  // Super Admin: Outsiders whose subscription ends within 2 days or has ended.
  const subscriptions=useSubscriptionAlerts(superUser);
  const [notices,setNotices]=useState([]);
  const load=useCallback(async()=>{
    try{
      const response=await authorizedFetch('/api/assignment-notices',{cache:'no-store'});
      if(!response.ok)return;
      const body=await response.json();
      if(Array.isArray(body?.notices)){
        setNotices(body.notices);
        // A reminder an admin shared: the due list rereads too.
        if(body.notices.some(notice=>notice.type==='reminder.shared'))announceReminders();
      }
    }catch{ /* keep what is shown; the next read tries again */ }
  },[]);
  useEffect(()=>{
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},READ_EVERY);
    const shown=()=>{if(document.visibilityState==='visible')load();};
    document.addEventListener('visibilitychange',shown);
    window.addEventListener(REMINDERS_CHANGED,load);
    return ()=>{clearInterval(poll);document.removeEventListener('visibilitychange',shown);window.removeEventListener(REMINDERS_CHANGED,load);};
  },[load]);
  const dismiss=useCallback(ids=>{
    const list=[].concat(ids);
    setNotices(previous=>previous.filter(notice=>!list.includes(notice.id)));
    authorizedFetch('/api/assignment-notices'+(list.length===1?'/'+list[0]:''),{method:'DELETE',
      ...(list.length===1?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:list})})}).catch(()=>{});
  },[]);
  return <WaitingAlerts alerts={[]} onDismiss={()=>{}}
    reminderAlerts={reminders.alerts} onDismissReminder={reminders.dismiss} onOpenReminder={reminder=>{reminders.dismiss(reminder.id);openReminder(reminder);}}
    taskAlerts={newTasks.alerts} onDismissTask={newTasks.dismiss} onOpenTask={task=>{newTasks.dismiss(task.id);openTask(task);}}
    subscriptionAlerts={subscriptions.alerts} onDismissSubscription={subscriptions.dismiss} onOpenSubscription={openSubscription}
    assignmentAlerts={notices} onDismissAssignment={dismiss}
    onOpenAssignment={notice=>{
      dismiss(notice.id);
      // A reminder about one of this account's clients: the Calendar opens on it. The
      // rest point at a chat or a number, which appear here once a number is open.
      if(notice.type==='reminder.shared')openReminder({id:notice.reminder.id,dueDate:notice.reminder.dueDate});
    }}
    chatAlerts={teamChat?.alerts??[]} onOpenChat={alert=>teamChat?.open(alert.contactId)} onDismissChat={alert=>teamChat?.markRead(alert.contactId)}/>;
}
