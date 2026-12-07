import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import AppHeader from '../app-header'
import ConfirmModal from '../confirm-modal'
import DayRangeFilter from '../day-range-filter'
import DebtCard from '../debt-card'
import DebtCleanupModal from '../debt-cleanup-modal'
import DebtFormModal from '../debt-form-modal'
import ExpenseFormModal from '../expense-form-modal'
import Pagination from '../pagination'
import SelectField from '../select-field'
import SheetSyncModal from '../sheet-sync-modal'
import { DebtGridSkeleton } from '../skeleton'
import { DEBT_PAGE_SIZE } from '../../constants/pagination'
import { subscriptionHistoryDays } from '../../constants/subscription-plans'
import { useAuth } from '../../hooks/use-auth'
import { usePeopleFaces } from '../../hooks/use-people-faces'
import { isSuperAdmin } from '../../lib/auth-utils'
import { copyTextToClipboard } from '../../lib/clipboard'
import {
  buildDebtShareText,
  debtInvolvesEmail,
  formatRupee,
} from '../../lib/debt-utils'
import type { DayRange } from '../../lib/leaderboard'
import { mergePeople } from '../../lib/overview-stats'
import { notifyDebtMail, notifyExpenseMail } from '../../services/mail.service'
import {
  createDebt,
  applyDebtCleanup,
  previewDebtCleanup,
  createDebtShareToken,
  createExpenseDebts,
  deleteDebt,
  listDebtPage,
  requestDebtClose,
  setDebtStatus,
  updateDebt,
} from '../../services/debts.service'
import { createSheetImportDebts } from '../../services/sheet-sync.service'
import { listMasterUserOptions } from '../../services/users.service'
import { DEBT_STATUS, type Debt, type DebtInput } from '../../types/debt'
import type { ExpenseSubmission } from '../../types/expense'
import type { SheetSyncSubmission } from '../../types/sheet-sync'
import type { MasterUserOption } from '../../types/user-option'
import type { PaginationMeta } from '../../types/pagination'
import type { DebtCleanupPreview } from '../../types/debt-cleanup'

type FilterKey = 'open' | 'requested' | 'closed'

const FILTERS: Array<{ id: FilterKey; label: string }> = [
  { id: 'open', label: 'Open' },
  { id: 'requested', label: 'Waiting' },
  { id: 'closed', label: 'Closed' },
]

const DebtOverviewContent = () => {
  const reduceMotion = useReducedMotion()
  const { user, activeGroup, refreshContext, logout } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const isAdmin = isSuperAdmin(user)
  const requestedPerson = searchParams.get('person') ?? ''
  const signedInEmail = user?.email ?? ''
  const historyDayLimit = subscriptionHistoryDays(
    activeGroup?.subscription.historyMonths ?? 2,
  )

  const [debts, setDebts] = useState<Debt[]>([])
  const [users, setUsers] = useState<MasterUserOption[]>([])
  const [filter, setFilter] = useState<FilterKey>('open')
  const [range, setRange] = useState<DayRange>(30)
  const effectiveRange =
    range <= historyDayLimit ? range : (historyDayLimit as DayRange)
  const [page, setPage] = useState(1)
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: DEBT_PAGE_SIZE,
    total: 0,
    totalPages: 1,
  })
  const [personEmail, setPersonEmail] = useState(
    requestedPerson || signedInEmail,
  )
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [actionLoading, setActionLoading] = useState(false)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isExpenseModalOpen, setIsExpenseModalOpen] = useState(false)
  const [isSheetSyncOpen, setIsSheetSyncOpen] = useState(false)
  const [editingDebt, setEditingDebt] = useState<Debt | undefined>()
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [copied, setCopied] = useState(false)
  const [shareText, setShareText] = useState('')
  const [debtToDelete, setDebtToDelete] = useState<Debt | null>(null)
  const [debtToRequest, setDebtToRequest] = useState<Debt | null>(null)
  const [debtToClose, setDebtToClose] = useState<Debt | null>(null)
  const [debtToReopen, setDebtToReopen] = useState<Debt | null>(null)
  const [cleanupSelection, setCleanupSelection] = useState<{
    scope: string
    debts: Debt[]
  }>({ scope: '', debts: [] })
  const [cleanupPreview, setCleanupPreview] = useState<{
    scope: string
    plan: DebtCleanupPreview
  } | null>(null)
  const [isPreviewingCleanup, setIsPreviewingCleanup] = useState(false)
  const [isApplyingCleanup, setIsApplyingCleanup] = useState(false)
  const [cleanupError, setCleanupError] = useState('')
  const cleanupRequest = useRef(0)
  const debtRequest = useRef(0)
  const [loadedDebtView, setLoadedDebtView] = useState('')
  const [leaveTarget, setLeaveTarget] = useState<
    Record<string, { x: number; y: number }>
  >({})
  const [tabPulse, setTabPulse] = useState<FilterKey | null>(null)
  const filterRefs = useRef<Partial<Record<FilterKey, HTMLButtonElement>>>({})
  const cardRefs = useRef<Partial<Record<string, HTMLDivElement>>>({})
  const faces = usePeopleFaces(
    debts.flatMap((debt) => [debt.debtorEmail, debt.creditorEmail]),
  )

  const selectedPersonId =
    personEmail.trim().toLowerCase() === user?.email.trim().toLowerCase()
      ? (user?.id ?? null)
      : (users.find(
          (person) =>
            person.email.trim().toLowerCase() ===
            personEmail.trim().toLowerCase(),
        )?.id ?? null)
  const selectedStatus =
    filter === 'requested'
      ? DEBT_STATUS.CLOSE_REQUESTED
      : filter === 'closed'
        ? DEBT_STATUS.CLOSED
        : DEBT_STATUS.OPEN
  const cleanupScope = `${activeGroup?.id}/${personEmail}/${selectedPersonId}/${effectiveRange}/${selectedStatus}`
  const debtView = `${cleanupScope}/${selectedPersonId}/${page}`
  const currentDebtView = loadedDebtView === debtView && !isLoading
  const canSelectCleanup =
    isAdmin &&
    selectedStatus === DEBT_STATUS.OPEN &&
    (!personEmail || selectedPersonId !== null)
  const selectedDebts =
    canSelectCleanup && cleanupSelection.scope === cleanupScope
      ? cleanupSelection.debts
      : []
  const selectedDebtIds = new Set(selectedDebts.map((debt) => debt.id))
  const visibleCleanupPreview =
    canSelectCleanup && cleanupPreview?.scope === cleanupScope
      ? cleanupPreview.plan
      : null
  const cleanupBusy = isPreviewingCleanup || isApplyingCleanup

  const resetCleanup = useCallback(() => {
    cleanupRequest.current += 1
    setCleanupSelection({ scope: '', debts: [] })
    setCleanupPreview(null)
    setCleanupError('')
    setIsPreviewingCleanup(false)
  }, [])

  const toggleCleanupDebt = (debt: Debt) => {
    if (!canSelectCleanup || !currentDebtView || cleanupBusy || actionLoading)
      return
    setCleanupError('')
    setCleanupSelection((current) => {
      const existing = current.scope === cleanupScope ? current.debts : []
      return {
        scope: cleanupScope,
        debts: existing.some((item) => item.id === debt.id)
          ? existing.filter((item) => item.id !== debt.id)
          : existing.length < 100
            ? [...existing, debt]
            : existing,
      }
    })
  }

  const handlePreviewCleanup = async () => {
    if (!isAdmin || !activeGroup || selectedDebts.length < 2 || cleanupBusy)
      return
    setIsPreviewingCleanup(true)
    setCleanupError('')
    const request = ++cleanupRequest.current
    try {
      const plan = await previewDebtCleanup(
        activeGroup.id,
        selectedDebts.map((debt) => debt.id),
      )
      if (request === cleanupRequest.current)
        setCleanupPreview({ scope: cleanupScope, plan })
    } catch (err) {
      if (request === cleanupRequest.current)
        setCleanupError(
          err instanceof Error ? err.message : 'Could not preview debt cleanup',
        )
    } finally {
      if (request === cleanupRequest.current) setIsPreviewingCleanup(false)
    }
  }

  const loadDebts = useCallback(async () => {
    if (!activeGroup) return
    const request = ++debtRequest.current
    setIsLoading(true)
    try {
      const result = await listDebtPage(activeGroup.id, {
        page,
        pageSize: DEBT_PAGE_SIZE,
        status: selectedStatus,
        personId: personEmail ? selectedPersonId : null,
        days: effectiveRange,
      })
      if (request === debtRequest.current) {
        setDebts(result.debts)
        setPagination(result.pagination)
        setLoadedDebtView(debtView)
      }
    } finally {
      if (request === debtRequest.current) setIsLoading(false)
    }
  }, [
    activeGroup,
    effectiveRange,
    page,
    personEmail,
    selectedPersonId,
    selectedStatus,
    debtView,
  ])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      resetCleanup()
      setPersonEmail(requestedPerson || signedInEmail)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [requestedPerson, signedInEmail, resetCleanup])

  useEffect(() => {
    if (!user?.email || !activeGroup) return

    let cancelled = false

    const loadPeople = isAdmin
      ? listMasterUserOptions(activeGroup.id)
          .then((nextUsers) => {
            if (!cancelled) setUsers(nextUsers)
          })
          .catch((err) => {
            if (!cancelled) {
              setError(
                err instanceof Error ? err.message : 'Failed to load people',
              )
            }
          })
      : Promise.resolve()

    void loadPeople

    return () => {
      cancelled = true
    }
  }, [activeGroup, isAdmin, user?.email])

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      void loadDebts()
        .then(() => {
          if (!cancelled) setError('')
        })
        .catch((err) => {
          if (!cancelled)
            setError(
              err instanceof Error ? err.message : 'Failed to load debts',
            )
        })
    }, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [loadDebts])

  const handleLogout = () => {
    logout()
    navigate('/login', { replace: true })
  }

  const handleApplyCleanup = async () => {
    if (!isAdmin || !activeGroup || !visibleCleanupPreview || isApplyingCleanup)
      return
    setIsApplyingCleanup(true)
    setCleanupError('')
    setError('')
    setSuccess('')
    try {
      const result = await applyDebtCleanup(
        activeGroup.id,
        visibleCleanupPreview,
      )
      // Clear the accepted plan before refreshing: a refresh failure must never
      // leave a successful financial operation available for a second submission.
      setCleanupPreview(null)
      setCleanupSelection({ scope: '', debts: [] })
      setDebts([])
      setSuccess(
        result.createdCount
          ? `${result.removedCount} original debts replaced with ${result.createdCount} open ${result.createdCount === 1 ? 'debt' : 'debts'}. Everyone’s net balance is unchanged.`
          : `${result.removedCount} debts cancelled. No replacement debts were needed. Everyone’s net balance is unchanged.`,
      )
      if (page !== 1) setPage(1)
      try {
        if (page === 1) await loadDebts()
        await refreshContext()
      } catch (err) {
        setError(
          `Cleanup was saved, but the view could not refresh. ${err instanceof Error ? err.message : 'Please reload this page.'}`,
        )
      }
    } catch (err) {
      setCleanupError(
        err instanceof Error ? err.message : 'Could not replace debts',
      )
    } finally {
      setIsApplyingCleanup(false)
    }
  }

  const aimCardAtTab = (debtId: string, tab: FilterKey) => {
    const card = cardRefs.current[debtId]
    const target = filterRefs.current[tab]
    const offset = { x: 0, y: -72 }

    if (card && target) {
      const from = card.getBoundingClientRect()
      const to = target.getBoundingClientRect()
      offset.x = to.left + to.width / 2 - (from.left + from.width / 2)
      offset.y = to.top + to.height / 2 - (from.top + from.height / 2)
    }

    setLeaveTarget((current) => ({ ...current, [debtId]: offset }))
    setTabPulse(tab)
  }

  useEffect(() => {
    if (!tabPulse) return
    const timer = window.setTimeout(() => setTabPulse(null), 700)
    return () => window.clearTimeout(timer)
  }, [tabPulse])

  const runAction = async (work: () => Promise<unknown>, message: string) => {
    setActionLoading(true)
    setError('')
    setSuccess('')

    try {
      await work()
      await loadDebts()
      setSuccess(message)
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed')
      return false
    } finally {
      setActionLoading(false)
    }
  }

  const handleSaveDebt = async (input: DebtInput) => {
    if (!user || !activeGroup) return

    setIsSubmitting(true)
    setError('')

    try {
      if (editingDebt) {
        await updateDebt(activeGroup.id, editingDebt.id, input)
        setSuccess('Debt updated.')
      } else {
        const created = await createDebt(activeGroup.id, input)
        const mail = await notifyDebtMail('debt_created', created)
        setSuccess(
          mail.sent
            ? 'Debt added. Both people were emailed.'
            : `Debt added. ${mail.message}`,
        )
      }
      await loadDebts()
      await refreshContext()
      setIsModalOpen(false)
      setEditingDebt(undefined)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleCreateExpense = async (input: ExpenseSubmission) => {
    if (!user || !activeGroup) return

    setIsSubmitting(true)
    setError('')
    setSuccess('')

    try {
      const created = await createExpenseDebts(activeGroup.id, input)
      if (created.length === 0) {
        setSuccess(
          'Expense saved to history. Everyone paid their own share, so no debts were needed.',
        )
      } else {
        const mail = await notifyExpenseMail(input, created)
        setSuccess(
          mail.sent
            ? `Expense created. ${created.length} ${created.length === 1 ? 'debt' : 'debts'} added and ${mail.count} ${mail.count === 1 ? 'person was' : 'people were'} emailed.`
            : `Expense created. ${created.length} ${created.length === 1 ? 'debt was' : 'debts were'} added. ${mail.message}`,
        )
      }
      await loadDebts()
      await refreshContext()
      setIsExpenseModalOpen(false)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleSheetSync = async (input: SheetSyncSubmission) => {
    if (!user) return

    setIsSubmitting(true)
    setError('')
    setSuccess('')

    try {
      const created = await createSheetImportDebts(activeGroup!.id, input)
      const mail = await notifyExpenseMail(
        {
          note: input.note,
          expenseDate: input.expenseDate,
          totalAmount: created.reduce((sum, debt) => sum + debt.amount, 0),
        },
        created,
      )
      setSuccess(
        mail.sent
          ? `${input.sheetTitle} synced. ${created.length} ${created.length === 1 ? 'debt' : 'debts'} created and ${mail.count} ${mail.count === 1 ? 'person was' : 'people were'} emailed.`
          : `${input.sheetTitle} synced. ${created.length} ${created.length === 1 ? 'debt was' : 'debts were'} created. ${mail.message}`,
      )
      await loadDebts()
      await refreshContext()
      setIsSheetSyncOpen(false)
    } finally {
      setIsSubmitting(false)
    }
  }

  const people = useMemo(() => {
    const self =
      user?.email && user.name ? [{ name: user.name, email: user.email }] : []
    const mine = user?.email
      ? debts.filter((debt) => debtInvolvesEmail(debt, user.email))
      : []

    return mergePeople(
      isAdmin ? [...users, ...self] : self,
      isAdmin ? debts : mine,
    )
  }, [debts, isAdmin, user, users])

  const selectedPerson = people.find(
    (person) =>
      person.email.trim().toLowerCase() === personEmail.trim().toLowerCase(),
  )

  const pagedDebts = loadedDebtView === debtView ? debts : []
  const debtCreationBlocked = activeGroup?.canCreateDebt === false

  return (
    <div className="page-shell">
      <AppHeader
        title="Debts"
        subtitle={
          isAdmin
            ? 'Filter by person, then add, simplify, or close a karja.'
            : 'Ask to close what you will give. Close what you will get.'
        }
        onLogout={handleLogout}
        navAside={
          <DayRangeFilter
            value={effectiveRange}
            maxDays={historyDayLimit}
            onChange={(next) => {
              resetCleanup()
              setRange(next)
              setPage(1)
            }}
          />
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/expense-history" className="btn-secondary">
              Expense history
            </Link>
            {isAdmin && !debtCreationBlocked ? (
              <div className="flex flex-wrap gap-2">
                {activeGroup?.sheetSyncEnabled ? (
                  <button
                    type="button"
                    onClick={() => setIsSheetSyncOpen(true)}
                    className="btn-secondary"
                  >
                    Sync with sheet
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setEditingDebt(undefined)
                    setIsModalOpen(true)
                  }}
                  className="btn-secondary"
                >
                  Add debt
                </button>
                <button
                  type="button"
                  onClick={() => setIsExpenseModalOpen(true)}
                  className="btn-primary"
                >
                  Add expense
                </button>
              </div>
            ) : null}
          </div>
        }
      />

      <main
        className={`mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 ${selectedDebts.length ? 'pb-32!' : ''}`}
      >
        {debtCreationBlocked ? (
          <div className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <strong className="font-semibold">New debts are paused.</strong>{' '}
            {activeGroup?.freezeReason ||
              'The subscription controlling this group has reached a limit.'}{' '}
            Existing debts and settlement history remain available.{' '}
            {activeGroup?.subscriptionOwner.id === user?.id ? (
              <Link to="/profile#plans" className="link-accent">
                Compare plans and upgrade
              </Link>
            ) : (
              <>
                Ask {activeGroup?.subscriptionOwner.name} to upgrade the group’s
                plan.
              </>
            )}
          </div>
        ) : null}
        {error ? <div className="alert-error mb-6">{error}</div> : null}
        {success ? <div className="alert-success mb-6">{success}</div> : null}

        <section>
          <div className="mb-5 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <h2 className="text-lg font-semibold text-high">
              {selectedPerson
                ? `${selectedPerson.name}'s debts`
                : 'Everyone’s debts'}
            </h2>
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <SelectField
                ariaLabel="Filter by person"
                className="mt-0 w-full sm:w-48"
                value={selectedPerson?.email ?? ''}
                onChange={(email) => {
                  resetCleanup()
                  setPersonEmail(email)
                  setPage(1)
                }}
                options={[
                  { value: '', label: 'Everyone' },
                  ...people.map((person) => ({
                    value: person.email,
                    label: person.name,
                  })),
                ]}
              />
              {selectedPerson ? (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    if (!activeGroup || !selectedPersonId) return
                    const markCopied = () => {
                      setShareText('')
                      setCopied(true)
                      window.setTimeout(() => setCopied(false), 2000)
                    }
                    const revealText = (text: string) => {
                      setCopied(false)
                      setShareText(text)
                    }

                    void createDebtShareToken(activeGroup.id, selectedPersonId)
                      .then(({ token }) => {
                        const url = `${window.location.origin}/share/${token}`
                        const text = buildDebtShareText({
                          debts,
                          email: selectedPerson.email,
                          name: selectedPerson.name,
                          url,
                        })
                        return copyTextToClipboard(text).then((didCopy) => {
                          if (didCopy) markCopied()
                          else revealText(text)
                        })
                      })
                      .catch((err) =>
                        setError(
                          err instanceof Error
                            ? err.message
                            : 'Could not create share link',
                        ),
                      )
                  }}
                >
                  {copied ? 'Summary copied' : 'Copy share message'}
                </button>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {FILTERS.map((item) => (
                  <motion.button
                    key={item.id}
                    ref={(node) => {
                      if (node) filterRefs.current[item.id] = node
                    }}
                    type="button"
                    onClick={() => {
                      resetCleanup()
                      setFilter(item.id)
                      setPage(1)
                    }}
                    animate={
                      tabPulse === item.id
                        ? { scale: [1, 1.08, 1] }
                        : { scale: 1 }
                    }
                    transition={{ duration: reduceMotion ? 0 : 0.45 }}
                    className={
                      filter === item.id ? 'filter-chip-active' : 'filter-chip'
                    }
                  >
                    {item.label}
                  </motion.button>
                ))}
              </div>
            </div>
          </div>

          {shareText ? (
            <div className="glass-card mb-5 p-4">
              <p className="text-sm font-medium text-high">
                Copy this share message:
              </p>
              <pre className="mt-2 whitespace-pre-wrap text-sm text-medium">
                {shareText}
              </pre>
            </div>
          ) : null}

          {isLoading || (loadedDebtView !== debtView && !error) ? (
            <DebtGridSkeleton />
          ) : (
            <>
              {pagedDebts.length === 0 ? (
                <div className="glass-card px-6 py-16 text-center">
                  <p className="text-sm font-medium text-medium">
                    No debts in this view
                  </p>
                  <p className="mt-1 text-sm text-low">
                    {isAdmin
                      ? 'Add a karja, or pick another person.'
                      : 'Nothing here for this filter yet.'}
                  </p>
                </div>
              ) : null}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                <AnimatePresence mode="popLayout" initial={false}>
                  {pagedDebts.map((debt) => {
                    const offset = leaveTarget[debt.id]

                    return (
                      <motion.div
                        key={debt.id}
                        layout
                        ref={(node) => {
                          if (node) cardRefs.current[debt.id] = node
                        }}
                        className="flex h-full min-w-0 flex-col rounded-3xl"
                        style={{ zIndex: offset ? 30 : 1 }}
                        initial={false}
                        exit={
                          reduceMotion || !offset
                            ? { opacity: 0, transition: { duration: 0 } }
                            : {
                                x: offset.x,
                                y: offset.y,
                                scale: 0.14,
                                opacity: 0,
                                transition: {
                                  duration: 0.62,
                                  ease: [0.22, 1, 0.36, 1],
                                },
                              }
                        }
                      >
                        <DebtCard
                          debt={debt}
                          isSelected={selectedDebtIds.has(debt.id)}
                          onToggleSelection={
                            canSelectCleanup ? toggleCleanupDebt : undefined
                          }
                          selectionDisabled={
                            !currentDebtView ||
                            cleanupBusy ||
                            actionLoading ||
                            (!selectedDebtIds.has(debt.id) &&
                              selectedDebts.length >= 100)
                          }
                          faces={faces}
                          currentUserEmail={user?.email}
                          isAdmin={isAdmin}
                          actionLoading={
                            actionLoading ||
                            cleanupBusy ||
                            selectedDebts.length > 0
                          }
                          onDelete={setDebtToDelete}
                          onRequestClose={setDebtToRequest}
                          onMarkClosed={setDebtToClose}
                          onReopen={setDebtToReopen}
                        />
                      </motion.div>
                    )
                  })}
                </AnimatePresence>
              </div>
            </>
          )}

          {pagedDebts.length > 0 ? (
            <div className="mt-6">
              <Pagination
                itemLabel="debts"
                pagination={{
                  ...pagination,
                }}
                onPageChange={setPage}
              />
            </div>
          ) : null}
        </section>
      </main>

      <AnimatePresence>
        {canSelectCleanup && selectedDebts.length > 0 ? (
          <motion.div
            key="cleanup-actions"
            className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-4 z-40 flex max-w-[calc(100vw-2rem)] flex-col items-start gap-2 sm:left-6"
            initial={{ opacity: 0, y: reduceMotion ? 0 : 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: reduceMotion ? 0 : 16 }}
            transition={{ duration: reduceMotion ? 0 : 0.18 }}
          >
            {cleanupError && !visibleCleanupPreview ? (
              <p className="alert-error max-w-sm shadow-lg" role="alert">
                {cleanupError}
              </p>
            ) : null}
            <div className="flex items-center gap-2 rounded-full border border-emerald-100 bg-white/95 p-2 shadow-xl backdrop-blur-xl">
              <button
                type="button"
                className="btn-primary"
                disabled={
                  selectedDebts.length < 2 || cleanupBusy || actionLoading
                }
                onClick={() => void handlePreviewCleanup()}
                title={
                  selectedDebts.length < 2
                    ? 'Select at least two open debts'
                    : 'Review suggested payments'
                }
              >
                {isPreviewingCleanup
                  ? 'Preparing…'
                  : `Clean up (${selectedDebts.length})`}
              </button>
              <button
                type="button"
                className="btn-ghost flex h-10 w-10 items-center justify-center rounded-full p-0"
                aria-label="Clear debt selection"
                disabled={cleanupBusy}
                onClick={resetCleanup}
              >
                <svg
                  viewBox="0 0 20 20"
                  fill="none"
                  className="h-4 w-4"
                  aria-hidden="true"
                >
                  <path
                    d="m5 5 10 10M15 5 5 15"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {visibleCleanupPreview ? (
        <DebtCleanupModal
          key={visibleCleanupPreview.token}
          preview={visibleCleanupPreview}
          isApplying={isApplyingCleanup}
          error={cleanupError}
          onClose={() => {
            if (!isApplyingCleanup) {
              setCleanupPreview(null)
              setCleanupError('')
            }
          }}
          onApply={() => void handleApplyCleanup()}
        />
      ) : null}

      <ConfirmModal
        isOpen={Boolean(debtToRequest)}
        title="Confirm that you paid?"
        message={
          debtToRequest
            ? `Confirm that you paid ${formatRupee(debtToRequest.amount)} to ${debtToRequest.creditorName}. They will be emailed and must confirm before this debt is closed.`
            : ''
        }
        confirmLabel="Yes, I paid"
        pendingLabel="Sending request…"
        tone="primary"
        isConfirming={actionLoading}
        onCancel={() => {
          if (!actionLoading) setDebtToRequest(null)
        }}
        onConfirm={() => {
          if (!debtToRequest || !user) return
          const debt = debtToRequest
          aimCardAtTab(debt.id, 'requested')
          void (async () => {
            let mailWarning = ''
            const didSave = await runAction(async () => {
              const updated = await requestDebtClose(activeGroup!.id, debt.id)
              const mail = await notifyDebtMail('payment_requested', updated)
              if (!mail.sent) mailWarning = mail.message
            }, 'Paid request sent. They were emailed to confirm.')
            if (!didSave) {
              setLeaveTarget((current) => {
                const nextTargets = { ...current }
                delete nextTargets[debt.id]
                return nextTargets
              })
              return
            }
            setDebtToRequest(null)
            if (mailWarning) {
              setSuccess('')
              setError(`Paid request saved. ${mailWarning}`)
            }
          })()
        }}
      />

      <ConfirmModal
        isOpen={Boolean(debtToClose)}
        message={
          debtToClose
            ? `Close the ${formatRupee(debtToClose.amount)} debt where ${debtToClose.debtorName} ${debtToClose.status === DEBT_STATUS.CLOSE_REQUESTED ? 'is giving' : 'will give'} ${debtToClose.creditorName}? Both people will get an email.`
            : ''
        }
        confirmLabel="Mark closed"
        pendingLabel="Closing..."
        tone="primary"
        isConfirming={actionLoading}
        onCancel={() => {
          if (!actionLoading) setDebtToClose(null)
        }}
        onConfirm={() => {
          if (!debtToClose || !user) return
          const debt = debtToClose
          aimCardAtTab(debt.id, 'closed')
          setDebtToClose(null)
          void (async () => {
            let mailWarning = ''
            const didClose = await runAction(async () => {
              const updated = await setDebtStatus(
                activeGroup!.id,
                debt.id,
                DEBT_STATUS.CLOSED,
              )
              const mail = await notifyDebtMail('debt_closed', updated)
              if (!mail.sent) mailWarning = mail.message
            }, 'Debt closed. Both people were emailed.')
            if (!didClose) {
              setLeaveTarget((current) => {
                const next = { ...current }
                delete next[debt.id]
                return next
              })
              return
            }
            if (mailWarning) {
              setSuccess('')
              setError(`Debt closed. ${mailWarning}`)
            }
          })()
        }}
      />

      <ConfirmModal
        isOpen={Boolean(debtToReopen)}
        title={
          debtToReopen?.status === DEBT_STATUS.CLOSE_REQUESTED
            ? 'Move this debt back to open?'
            : 'Reopen this debt?'
        }
        message={
          debtToReopen
            ? `${debtToReopen.status === DEBT_STATUS.CLOSE_REQUESTED ? 'Cancel the close request and move' : 'Move'} the ${formatRupee(debtToReopen.amount)} debt between ${debtToReopen.debtorName} and ${debtToReopen.creditorName} back to Open?`
            : ''
        }
        confirmLabel={
          debtToReopen?.status === DEBT_STATUS.CLOSE_REQUESTED
            ? 'Move to open'
            : 'Reopen debt'
        }
        pendingLabel="Moving…"
        tone="primary"
        isConfirming={actionLoading}
        onCancel={() => {
          if (!actionLoading) setDebtToReopen(null)
        }}
        onConfirm={() => {
          if (!debtToReopen || !user) return
          const debt = debtToReopen
          aimCardAtTab(debt.id, 'open')
          void runAction(
            () => setDebtStatus(activeGroup!.id, debt.id, DEBT_STATUS.OPEN),
            'Moved back to open.',
          ).then((didMove) => {
            if (didMove) {
              setDebtToReopen(null)
              return
            }
            setLeaveTarget((current) => {
              const nextTargets = { ...current }
              delete nextTargets[debt.id]
              return nextTargets
            })
          })
        }}
      />

      <ConfirmModal
        isOpen={Boolean(debtToDelete)}
        message={
          debtToDelete
            ? `Delete the ${formatRupee(debtToDelete.amount)} debt where ${debtToDelete.debtorName} will give ${debtToDelete.creditorName}? This cannot be undone.`
            : ''
        }
        isConfirming={actionLoading}
        onCancel={() => {
          if (!actionLoading) setDebtToDelete(null)
        }}
        onConfirm={() => {
          if (!debtToDelete) return
          const debt = debtToDelete
          void runAction(
            () => deleteDebt(activeGroup!.id, debt.id),
            'Debt deleted.',
          ).then((didDelete) => {
            if (didDelete) setDebtToDelete(null)
          })
        }}
      />

      {isAdmin && !debtCreationBlocked ? (
        <>
          <DebtFormModal
            isOpen={isModalOpen}
            mode={editingDebt ? 'edit' : 'create'}
            debt={editingDebt}
            users={users}
            isSubmitting={isSubmitting}
            onClose={() => {
              setIsModalOpen(false)
              setEditingDebt(undefined)
            }}
            onSubmit={handleSaveDebt}
          />
          {isExpenseModalOpen ? (
            <ExpenseFormModal
              isOpen
              users={users}
              isSubmitting={isSubmitting}
              onClose={() => setIsExpenseModalOpen(false)}
              onSubmit={handleCreateExpense}
            />
          ) : null}
          {isSheetSyncOpen && user ? (
            <SheetSyncModal
              isOpen
              groupId={activeGroup!.id}
              users={users}
              isSubmitting={isSubmitting}
              onClose={() => setIsSheetSyncOpen(false)}
              onAddPerson={() => {
                setIsSheetSyncOpen(false)
                navigate('/master')
              }}
              onSubmit={handleSheetSync}
            />
          ) : null}
        </>
      ) : null}
    </div>
  )
}

const DebtOverview = () => {
  const { activeGroup, user } = useAuth()
  return <DebtOverviewContent key={`${activeGroup?.id}/${user?.id}`} />
}

export default DebtOverview
