// Thread creation is separate from permission to execute a task.
export interface Ticket {
  number: number
  title: string
  state: 'open' | 'closed' | 'unknown' | 'unavailable'
  updatedAt: number | null
  checkedAt: number | null
}
export interface Suggestion {
  number: number
  title: string
  reason: string
  dueAt: number | null
  updatedAt: number
}
export interface PlanStep {
  number: number
  title: string
  state: 'open' | 'closed' | 'unknown'
  mode: 'ready' | 'active' | 'waiting' | 'later' | 'review'
  dependsOn: number[]
  dueAt: number | null
  forecastAt: number | null
  note: string
}
export interface Goal {
  title: string
  dueAt: number | null
  steps: PlanStep[]
}
export interface Project {
  goals?: Goal[]
  openCount?: number
  repo: string
  public: boolean
  suggestions: Suggestion[]
  syncedAt: number
}
export interface Thread {
  repo: string
  ticket: Ticket | null
  createdAt: number
  key: string
  notes: { key: string, text: string, at: number }[]
  codexId?: string
  handedAt?: number
}
export type PhoneUpdate =
  | {action:'newThread', repo:string, title:string, text:string, issue:number|null, key:string}
  | {action:'linkIssue', id:string, revision:number, issue:number}
  | {action:'schedule', id:string, revision:number, dueAt:number|null, forecastAt:number|null}
  | {action:'addNote', id:string, revision:number, key:string, text:string}
  | {action:'bindThread', id:string, revision:number, url:string}
export type WorkUpdate =
  | {action:'syncProject', project:Project}
  | {action:'syncIssue', id:string, revision:number, repo:string, ticket:Ticket}
  | {action:'bindCodex', id:string, revision:number, repo:string, codexId:string}
export type ThreadUpdate = PhoneUpdate | WorkUpdate
