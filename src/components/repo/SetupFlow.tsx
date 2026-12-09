import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api } from '../../api'
import type { Tower } from '../../hooks/useTower'
import { repoPath } from '../../lib/readiness'
import { RUNTIME_NAMES } from '../../lib/runtimes'
import type { Binding, ProviderModel } from '../../types'
import { PublishPlan, usePublishPlan } from '../runtime/PublishDialog'
import { PolicySummary } from './PolicySummary'
import { TemplateFields, useTemplateChoice } from './TemplateForm'

const STEPS = ['Choose a profile', 'Fit it to this repository', 'Review and publish'] as const
const REVIEWER_ID = 'reviewer'
const DEFAULTS = 'defaults'

/**
 * First policy for a repository in three steps: a profile, the values and models only this repository
 * knows, then a read of what will be enforced. Nothing reaches the repository before the last button.
 */
export function SetupFlow({ binding, tower }: { binding: Binding; tower: Tower }) {
  const navigate = useNavigate()
  const choice = useTemplateChoice()
  const [step, setStep] = useState(0)
  const [profile, setProfile] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const plan = usePublishPlan(binding)
  const [models, setModels] = useState<ProviderModel[]>([])
  const [workModel, setWorkModel] = useState(binding.defaultModel ?? '')
  const [reviewModel, setReviewModel] = useState(
    binding.agents.find((agent) => agent.id === REVIEWER_ID)?.model ?? '',
  )
  useEffect(() => {
    void api
      .models(binding.repositoryPath, binding.runtime ?? 'opencode')
      .then(setModels)
      .catch(() => setModels([]))
  }, [binding.repositoryPath, binding.runtime])
  // The reviewer only matters while some stage is reviewed by a model.
  const reviewed = binding.pipeline.some((gate) => gate.enabled && gate.autoReview !== false)
  const heading = useRef<HTMLHeadingElement>(null)
  const runtime = RUNTIME_NAMES[binding.runtime ?? 'opencode']

  // Each step replaces the last, so move focus to its heading for keyboard and screen reader users.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) first.current = false
    else heading.current?.focus()
  }, [step])

  const chosen = profile ?? choice.selected
  const usesTemplate = chosen !== DEFAULTS && choice.template !== null

  const toReview = async () => {
    setProblem(null)
    if (reviewed && !reviewModel.trim()) {
      return setProblem('Choose the model that reviews the agents\u2019 work.')
    }
    if (reviewed && reviewModel.trim() === workModel.trim()) {
      return setProblem('The reviewer must use a different model from the one whose work it reviews.')
    }
    setWorking(true)
    try {
      const base =
        usesTemplate && choice.template
          ? await api.applyTemplate(binding.id, choice.template.id, choice.params)
          : binding
      await api.saveBinding(binding.id, {
        defaultModel: workModel.trim() || null,
        agents: base.agents.map((agent) =>
          agent.id === REVIEWER_ID ? { ...agent, model: reviewModel.trim() || null } : agent,
        ),
      })
      await tower.refresh()
      setStep(2)
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'These values could not be saved.')
    } finally {
      setWorking(false)
    }
  }

  // Publishing is the point of this page, so a refusal is shown beside the button, not in the page banner.
  const publish = async () => {
    setProblem(null)
    setWorking(true)
    try {
      await api.publish(binding.id)
      await tower.refresh()
      navigate(repoPath.activity(binding.id))
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Publishing failed.')
    } finally {
      setWorking(false)
    }
  }

  const modelField = (
    id: string,
    label: string,
    hint: string,
    value: string,
    onChange: (next: string) => void,
    empty: string,
  ) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {models.length > 0 ? (
        <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">{empty}</option>
          {value && !models.some((model) => model.id === value) && <option value={value}>{value}</option>}
          {models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.id}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          value={value}
          placeholder="provider/model"
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      <p className="hint">{hint}</p>
    </div>
  )

  return (
    <section className="setup" aria-labelledby="setup-heading">
      <header className="setup-head">
        <div>
          <h2 id="setup-heading">Set up policy for {binding.repositoryName}</h2>
          <p className="meta">
            Agents will run on {runtime}. Nothing is written to the repository until you publish.
          </p>
        </div>
        <Link className="setup-skip" to={repoPath.policy(binding.id)}>
          Customise everything instead
        </Link>
      </header>

      <ol className="steps" aria-label="Setup progress">
        {STEPS.map((label, index) => (
          <li
            key={label}
            className={index === step ? 'current' : index < step ? 'done' : ''}
            aria-current={index === step ? 'step' : undefined}
          >
            <span className="step-number" aria-hidden="true">
              {index + 1}
            </span>
            <span>
              {label}
              {index < step && <span className="sr-only"> (done)</span>}
            </span>
          </li>
        ))}
      </ol>

      <div className="panel setup-step">
        <h3 ref={heading} tabIndex={-1}>
          {STEPS[step]}
        </h3>

        {step === 0 && (
          <>
            <p className="hint">
              A profile sets what the agents may edit, run and fetch for one kind of QA work. You can change
              any of it later.
            </p>
            {!choice.loaded ? (
              <div className="skeleton" aria-hidden="true">
                <span />
                <span />
              </div>
            ) : (
              <fieldset className="choices">
                <legend className="sr-only">Profile</legend>
                {choice.templates.map((template) => (
                  <label key={template.id} className={chosen === template.id ? 'choice chosen' : 'choice'}>
                    <input
                      type="radio"
                      name="profile"
                      checked={chosen === template.id}
                      onChange={() => {
                        setProfile(template.id)
                        choice.choose(template.id)
                      }}
                    />
                    <span className="choice-name">{template.name}</span>
                    <span className="choice-about">{template.description}</span>
                  </label>
                ))}
                <label className={chosen === DEFAULTS ? 'choice chosen' : 'choice'}>
                  <input
                    type="radio"
                    name="profile"
                    checked={chosen === DEFAULTS}
                    onChange={() => setProfile(DEFAULTS)}
                  />
                  <span className="choice-name">Tower defaults</span>
                  <span className="choice-about">
                    The default pipeline and agents as they are, with no stack skills. Suits a first look, or
                    a stack without a profile.
                  </span>
                </label>
              </fieldset>
            )}
            <div className="setup-actions">
              <button type="button" className="primary" disabled={!choice.loaded} onClick={() => setStep(1)}>
                Continue
              </button>
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <p className="hint">
              {usesTemplate && choice.template
                ? `${choice.template.name} needs a few things about this repository, and the models to use. The suggestions are its usual values.`
                : 'Choose the models the agents use. Everything else starts from the Tower defaults.'}
            </p>
            {usesTemplate && (
              <TemplateFields
                bindingId={binding.id}
                params={choice.params}
                onChange={choice.setParams}
                fields={choice.template?.fields}
              />
            )}
            <div className="template-fields">
              {modelField(
                'setup-work-model',
                'Model the agents work with',
                'Used by every agent that has no model of its own.',
                workModel,
                setWorkModel,
                `${runtime} default`,
              )}
              {reviewed &&
                modelField(
                  'setup-review-model',
                  'Model that reviews their work',
                  'A different model, so no model grades its own output.',
                  reviewModel,
                  setReviewModel,
                  'Choose a model',
                )}
            </div>
            {problem && (
              <p className="banner error" role="alert">
                {problem}
              </p>
            )}
            <div className="setup-actions">
              <button type="button" onClick={() => setStep(0)}>
                Back
              </button>
              <button type="button" className="primary" disabled={working} onClick={() => void toReview()}>
                {working ? 'Saving…' : 'Continue to review'}
              </button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <p className="hint">
              This is what agents in {binding.repositoryName} will run under. Publishing writes it to the
              repository and checks what {runtime} makes of it.
            </p>
            <PolicySummary binding={binding} />
            <details
              className="setup-files"
              open={plan.missing.length > 0 || plan.blockers.length > 0 || undefined}
            >
              <summary>What publishing writes</summary>
              <PublishPlan plan={plan} />
            </details>
            {problem && (
              <p className="banner error" role="alert">
                {problem}
              </p>
            )}
            <div className="setup-actions">
              <button type="button" onClick={() => setStep(1)}>
                Back
              </button>
              <Link className="button-link" to={repoPath.policy(binding.id)}>
                Adjust details first
              </Link>
              <button type="button" className="primary" disabled={working} onClick={() => void publish()}>
                {working ? 'Publishing…' : plan.refused ? 'Publish anyway' : 'Publish and enforce'}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
