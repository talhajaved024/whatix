import Icon from "./Icon.jsx";

// The neutral pane shown in the conversation area while no chat is open: at sign-in, and
// after Escape or the phone's Back button closes a chat (as WhatsApp Web does). Admins can
// start a new chat from here; `error` is a message that would otherwise sit in the composer
// (for example a file dropped or pasted while no chat is open).
export default function ChatIdle({onNewChat,error}) {
  return <div className="chat-idle">
    <div className="chat-idle-card">
      <img className="chat-idle-logo" src="/whatix.svg" alt="" width="64" height="64"/>
      <h2>Whatix!</h2>
      <p>Choose a chat from the list to read and reply to messages.</p>
      {onNewChat && <button type="button" className="chat-idle-new" onClick={onNewChat}><Icon name="chat" size={16}/>New chat</button>}
      {error && <div className="error" role="alert">{error}</div>}
    </div>
    <p className="chat-idle-tip"><kbd>Esc</kbd> closes the open chat</p>
  </div>;
}
