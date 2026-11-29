export interface TriggerConfig {label?: string; approvalMode?: 'ask'|'auto'|'never'; comments?: boolean; publish?: boolean}
export interface TriggerSource {kind: 'label'|'issue_comment'|'pr_comment'; issue:number; author:string; url:string}

export function triggerUsers(value: string | undefined) {
  return new Set((value ?? '').split(',').map(login => login.trim().toLowerCase()).filter(Boolean))
}

export function commentCommand(users: ReadonlySet<string>, comment: {user?:{login?:string}; author_association?:string; body?:string}) {
  if (!users.has(comment.user?.login?.toLowerCase() ?? '')) return
  if (!['OWNER','MEMBER','COLLABORATOR'].includes(comment.author_association ?? '')) return
  const body = comment.body ?? ''
  if (!body.startsWith('/puffin ') || /<!--\s*puffin:/i.test(body)) return
  return body.slice('/puffin '.length).trim() || undefined
}

export function labelActor<T extends {id:number;event:string;label?:{name?:string};actor?:{login?:string}}>(users: ReadonlySet<string>, label: string, events:T[]) {
  // An older authorized label cannot authorize a later remove/reapply by somebody else.
  const latest = events.filter(item => (item.event === 'labeled' || item.event === 'unlabeled') && item.label?.name === label)
    .sort((a,b) => b.id-a.id)[0]
  if (latest?.event === 'labeled' && users.has(latest.actor?.login?.toLowerCase() ?? '')) return latest
}
