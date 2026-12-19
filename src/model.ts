import type { Project, Thread } from './threadTypes.ts'
// All timestamps are UTC epoch milliseconds. Only a Parent can own children.
export type Stage = 'scheduled' | 'work' | 'settled' | 'archived'
export type Actor = 'human' | 'parent' | 'child' | 'external' | 'none'
export type Quality = 'pending' | 'passed' | 'failed'
export interface Child {
  id: string
  title: string
  status: 'queued' | 'running' | 'blocked' | 'done'
  quality: Quality
  evidence: string
}
export type Request = {
  question: string
  instructions: string
  url?: string
} & (
  | { kind: 'question'; choices?: string[] }
  | { kind: 'criteria' | 'acceptance'; choices?: never }
)
export interface Parent {
  thread?: Thread
  id: string
  title: string
  stage: Stage
  actor: Actor
  summary: string
  next: string
  criteria: string[]
  reviewed: boolean
  children: Child[]
  quality: Quality
  evidence: string
  request: Request | null
  dueAt: number | null
  startAt: number | null
  forecastAt: number | null
  heldAt: number | null
  revision: number
  updatedAt: number
  threadUrl?: string
  demo?: boolean
  archivedFrom?: 'settled' | 'scheduled'
}
export type Action = 'answer' | 'accept' | 'return' | 'hold' | 'resume' | 'archive' | 'restore' | 'start'
export interface Command {
  id: string
  revision: number
  action: Action
  note: string
  key: string
}
export interface Decision extends Command {
  at: number
  receivedAt: number | null
  prompt?: string
}
export interface Board {
  projects?: Project[]
  parents: Parent[]
  decisions: Decision[]
}
