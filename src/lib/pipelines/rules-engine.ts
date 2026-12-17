import type {
  DealStatus,
  LeadIntelligenceRule,
  LeadRuleTriggerEvent,
  LeadTemperature,
  PipelineStage,
} from '@/types'

const TEMP_RANK: Record<LeadTemperature, number> = {
  unclassified: 0,
  cold: 1,
  warm: 2,
  hot: 3,
}

const NEGATION_OR_CONFLICT_RE =
  /\b(?:don'?t\s+want|do\s+not\s+want|not\s+interested|no\s+longer\s+interested|already\s+booked|already\s+attended|already\s+paid|cancel(?:\s+my)?|reschedule|stop\s+messaging|nahi\s+chahiye|nahi\s+lena|mat\s+bhejo|interest\s+nahi)\b/i

export function normalizeRuleText(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isWithinOneTypo(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  if (a[0] !== b[0]) return false

  let i = 0
  let j = 0
  let diffs = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1
      j += 1
      continue
    }
    diffs += 1
    if (diffs > 1) return false
    // Adjacent transposition check
    if (
      i + 1 < a.length &&
      j + 1 < b.length &&
      a[i] === b[j + 1] &&
      a[i + 1] === b[j]
    ) {
      i += 2
      j += 2
      continue
    }
    if (a.length > b.length) i += 1
    else if (b.length > a.length) j += 1
    else {
      i += 1
      j += 1
    }
  }
  if (i < a.length || j < b.length) diffs += 1
  return diffs <= 1
}

export function textContainsTerm(
  normalizedText: string,
  rawTerm: string,
  wholeWord: boolean,
): boolean {
  const term = normalizeRuleText(rawTerm)
  if (!term) return false
  if (!wholeWord) {
    if (normalizedText.includes(term)) return true
  } else {
    const re = new RegExp(
      `(?:^|[^\\p{L}\\p{N}_])${escapeRegex(term)}(?:$|[^\\p{L}\\p{N}_])`,
      'u',
    )
    if (re.test(normalizedText)) return true
  }

  // Controlled single-typo tolerance for single Latin words >= 5 chars
  if (/^[a-z]{5,}$/.test(term)) {
    const words = normalizedText.split(/[^\p{L}\p{N}_]+/u)
    for (const w of words) {
      if (w.length >= 4 && isWithinOneTypo(term, w)) {
        return true
      }
    }
  }
  return false
}

export function hasNegatedPositiveIntent(
  normalizedText: string,
  rule: LeadIntelligenceRule,
): boolean {
  const isPositiveRule =
    rule.actions.set_temperature === 'hot' ||
    rule.actions.set_temperature === 'warm' ||
    (typeof rule.actions.score_delta === 'number' && rule.actions.score_delta > 0)
  if (!isPositiveRule) return false
  return NEGATION_OR_CONFLICT_RE.test(normalizedText)
}

export interface EvaluationInput {
  messageText: string
  recentCustomerMessages?: string[]
  triggerEvent?: LeadRuleTriggerEvent
  flowId?: string | null
  nodeKey?: string | null
  replyId?: string | null
  currentTemperature: LeadTemperature
  currentScore: number | null
  currentStageId: string | null
  dealStatus?: DealStatus
  stages: PipelineStage[]
  rules: LeadIntelligenceRule[]
  alreadyAppliedRuleIds?: ReadonlySet<string>
  autoScoringEnabled?: boolean
  autoMoveStages?: boolean
}

export interface MatchedRuleDetail {
  ruleId: string
  ruleName: string
  priority: number
  matchedTerms: string[]
  appliedTemperature?: LeadTemperature
  scoreDeltaApplied?: number
  proposedStageId?: string | null
  rule?: LeadIntelligenceRule
}

export interface ExcludedRuleDetail {
  ruleId: string
  ruleName: string
  priority: number
  reason: string
}

export interface EvaluationResult {
  matchedRules: MatchedRuleDetail[]
  excludedRules: ExcludedRuleDetail[]
  resultingTemperature: LeadTemperature
  resultingScore: number | null
  proposedStageId: string | null
  primaryMatchedRuleId: string | null
  primaryMatchedRuleName: string | null
  explanation: string
}

export function evaluateClassificationRules(
  input: EvaluationInput,
): EvaluationResult {
  const normalizedText = normalizeRuleText(input.messageText || '')
  const contextText =
    input.recentCustomerMessages && input.recentCustomerMessages.length > 0
      ? normalizeRuleText(
          [...input.recentCustomerMessages, input.messageText || ''].join(' '),
        )
      : normalizedText
  const trigger = input.triggerEvent ?? 'customer_message'
  const stageMap = new Map(input.stages.map((s) => [s.id, s]))

  const sortedRules = [...input.rules]
    .filter((r) => r.is_active)
    .sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at))

  let resultingTemp: LeadTemperature = input.currentTemperature ?? 'unclassified'
  let resultingScore: number | null = input.currentScore ?? null
  let proposedStageId: string | null = input.currentStageId ?? null
  let primaryMatchedRuleId: string | null = null
  let primaryMatchedRuleName: string | null = null

  const matchedRules: MatchedRuleDetail[] = []
  const excludedRules: ExcludedRuleDetail[] = []
  const reasons: string[] = []

  for (const rule of sortedRules) {
    if (rule.trigger_event !== trigger && !(trigger === 'new_enquiry' && rule.trigger_event === 'customer_message')) {
      continue
    }

    const cond = rule.conditions ?? {}
    const wholeWord = cond.whole_word !== false

    // 1. Excluded keywords always block the rule
    const excludedHit = (cond.excluded_keywords ?? []).find((kw) =>
      textContainsTerm(normalizedText, kw, wholeWord),
    )
    if (excludedHit) {
      excludedRules.push({
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        reason: `Excluded keyword matched: "${excludedHit}"`,
      })
      continue
    }

    // 2. Evaluate text + context conditions using AND / OR
    const checks: Array<{ ok: boolean; matchedTerm?: string; label: string }> = []
    const searchTarget =
      rule.condition_logic === 'AND' ? contextText : normalizedText

    const keywords = [...(cond.keywords ?? []), ...(cond.spelling_variations ?? [])]
    if (keywords.length > 0) {
      const hit = keywords.find((kw) => textContainsTerm(searchTarget, kw, wholeWord))
      checks.push({ ok: Boolean(hit), matchedTerm: hit, label: 'keywords' })
    }

    if ((cond.exact_phrases ?? []).length > 0) {
      const hit = (cond.exact_phrases ?? []).find(
        (ph) => normalizeRuleText(ph) === normalizedText || textContainsTerm(normalizedText, ph, false),
      )
      checks.push({ ok: Boolean(hit), matchedTerm: hit, label: 'exact_phrases' })
    }

    if ((cond.stage_ids ?? []).length > 0) {
      checks.push({
        ok: Boolean(proposedStageId && cond.stage_ids!.includes(proposedStageId)),
        label: 'stage',
      })
    }

    if ((cond.temperatures ?? []).length > 0) {
      checks.push({
        ok: cond.temperatures!.includes(resultingTemp),
        label: 'temperature',
      })
    }

    if (typeof cond.min_score === 'number') {
      checks.push({
        ok: resultingScore !== null && resultingScore >= cond.min_score,
        label: 'min_score',
      })
    }

    if (typeof cond.max_score === 'number') {
      checks.push({
        ok: resultingScore !== null && resultingScore <= cond.max_score,
        label: 'max_score',
      })
    }

    if (cond.flow_id) {
      checks.push({
        ok: input.flowId === cond.flow_id,
        label: 'flow_id',
      })
    }

    if (cond.node_key) {
      checks.push({
        ok: input.nodeKey === cond.node_key,
        label: 'node_key',
      })
    }

    if (cond.reply_id) {
      checks.push({
        ok: input.replyId === cond.reply_id,
        label: 'reply_id',
      })
    }

    const isLifecycleTrigger =
      trigger !== 'customer_message' && trigger !== 'new_enquiry'
    if (checks.length === 0 && !isLifecycleTrigger) continue

    const isMatch =
      checks.length === 0
        ? isLifecycleTrigger
        : rule.condition_logic === 'OR'
          ? checks.some((c) => c.ok)
          : checks.every((c) => c.ok)

    if (!isMatch) continue

    // 3. Negation / cancellation guardrail
    if (hasNegatedPositiveIntent(normalizedText, rule)) {
      excludedRules.push({
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        reason: 'Blocked by negation/cancellation guardrail',
      })
      continue
    }

    // 4. Greeting guardrail: never downgrade an existing Hot or Warm lead
    const acts = rule.actions ?? {}
    let appliedTemp: LeadTemperature | undefined
    if (acts.set_temperature) {
      const wouldDowngrade =
        TEMP_RANK[acts.set_temperature] < TEMP_RANK[resultingTemp]
      if (
        (rule.is_greeting_rule || TEMP_RANK[resultingTemp] >= TEMP_RANK.warm) &&
        wouldDowngrade &&
        rule.is_greeting_rule
      ) {
        excludedRules.push({
          ruleId: rule.id,
          ruleName: rule.name,
          priority: rule.priority,
          reason: `Greeting rule cannot downgrade existing ${resultingTemp} lead`,
        })
        continue
      }
      resultingTemp = acts.set_temperature
      appliedTemp = acts.set_temperature
    }

    // 5. Dynamic scoring with duplicate-rule guard & [0, 100] clamping
    let scoreDeltaApplied: number | undefined
    if (input.autoScoringEnabled !== false) {
      const alreadyApplied = input.alreadyAppliedRuleIds?.has(rule.id) ?? false
      if (typeof acts.set_score === 'number') {
        const clamped = Math.min(100, Math.max(0, Math.round(acts.set_score)))
        scoreDeltaApplied = clamped - (resultingScore ?? 0)
        resultingScore = clamped
      } else if (typeof acts.score_delta === 'number' && acts.score_delta !== 0) {
        if (!alreadyApplied) {
          const base = resultingScore ?? 0
          const next = Math.min(100, Math.max(0, Math.round(base + acts.score_delta)))
          scoreDeltaApplied = next - base
          resultingScore = next
        }
      }
    }

    // 6. Stage movement guardrails
    let ruleProposedStage: string | null = null
    if (
      input.autoMoveStages !== false &&
      acts.move_stage_id &&
      input.dealStatus !== 'won' &&
      input.dealStatus !== 'lost'
    ) {
      const targetStage = stageMap.get(acts.move_stage_id)
      const currentStage = proposedStageId ? stageMap.get(proposedStageId) : null
      if (targetStage && !targetStage.is_won) {
        const isBackward =
          currentStage != null && targetStage.position < currentStage.position
        if (!isBackward || acts.allow_backward_stage === true) {
          proposedStageId = targetStage.id
          ruleProposedStage = targetStage.id
        }
      }
    }

    if (!primaryMatchedRuleId) {
      primaryMatchedRuleId = rule.id
      primaryMatchedRuleName = rule.name
    }

    const matchedTerms = checks
      .map((c) => c.matchedTerm)
      .filter((t): t is string => Boolean(t))

    matchedRules.push({
      ruleId: rule.id,
      ruleName: rule.name,
      priority: rule.priority,
      matchedTerms,
      appliedTemperature: appliedTemp,
      scoreDeltaApplied,
      proposedStageId: ruleProposedStage,
      rule,
    })

    reasons.push(
      matchedTerms.length > 0
        ? `${rule.name} (${matchedTerms.join(', ')})`
        : rule.name,
    )

    if (rule.stop_on_match) break
  }

  return {
    matchedRules,
    excludedRules,
    resultingTemperature: resultingTemp,
    resultingScore,
    proposedStageId,
    primaryMatchedRuleId,
    primaryMatchedRuleName,
    explanation:
      reasons.length > 0
        ? `Matched: ${reasons.join(' → ')}`
        : 'No classification rules matched; existing state preserved.',
  }
}

export function simulateRules(input: EvaluationInput): EvaluationResult {
  return evaluateClassificationRules({
    ...input,
    autoScoringEnabled: true,
    autoMoveStages: true,
  })
}
