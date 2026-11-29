/** GitLab projects are identified by the configured host and the complete namespace path. */
export function gitlabHost() {
  const origin=(process.env.PUFFIN_GITLAB_URL ?? 'https://gitlab.com').replace(/\/$/,'')
  if(/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(origin) && !origin.includes('..')) return origin.slice(8).toLowerCase()
  if(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && Number(origin.split(':').at(-1))<=65535) return '127.0.0.1'
  throw Error('PUFFIN_GITLAB_URL 需要 HTTPS 主机或本机回环测试地址')
}
export function gitlabId(id:string) {
  const [host,...parts]=id.split('/')
  return parts.length>=2 && parts.length<=6 && host!=='github.com' && host===gitlabHost() && parts.every(p=>/^[a-z0-9][a-z0-9._-]*$/i.test(p) && !/\.(git|atom)$/i.test(p))
}
export function gitlabUrl(url:string) {
  const match=/^https:\/\/([a-z0-9.-]+)\/([a-z0-9._/-]+)$/i.exec(url)
  if(!match)return undefined
  const id=match[1].toLowerCase()+'/'+match[2].replace(/\/$/,'').replace(/\.git$/,'')
  return gitlabId(id)?id:undefined
}
