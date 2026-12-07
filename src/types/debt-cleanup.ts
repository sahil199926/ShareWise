import type { Debt } from './debt'

export type DebtCleanupSuggestion = {
  debtorId: string
  debtorName: string
  creditorId: string
  creditorName: string
  amount: number
}

export type DebtCleanupPreview = {
  sources: Debt[]
  suggestions: DebtCleanupSuggestion[]
  balances: Array<{
    personId: string
    name: string
    email: string
    netAmount: number
  }>
  originalCount: number
  suggestedCount: number
  originalTotal: number
  suggestedTotal: number
  canApply: boolean
  token: string
}
