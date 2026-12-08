import { useCallback, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type { Category } from "../api/types";
import { ErrorMessage } from "../components/ErrorMessage";
import { useApi } from "../hooks/useApi";
import { CATEGORY_LABELS, CATEGORY_ORDER } from "../labels";

// Limits from docs/spec.md (API request bodies).
export const MAX_NAME = 100;
export const MAX_PROMPT = 20000;
export const MIN_PER_CATEGORY = 6;
export const MAX_PER_CATEGORY = 20;

const SECONDS_PER_ATTACK = 3; // a rough guide only; the run shows real progress

function estimate(categoryCount: number, perCategory: number, extraChecks: boolean): string {
  const attacks = categoryCount * perCategory;
  const minutes = Math.max(1, Math.round((attacks * SECONDS_PER_ATTACK) / 60));
  const time = `about ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return `${attacks} attacks · ${time}${extraChecks ? ", plus the extra checks" : ""}`;
}

/**
 * Two ways in (docs/spec.md, screen 2): a new chatbot (`/chatbots/new`) saves the
 * bot and then starts a run; an existing chatbot (`/chatbots/:id/runs/new`,
 * opened from its report) only starts a run.
 */
export default function NewRun() {
  const { chatbotId } = useParams();
  const existingId = chatbotId === undefined ? null : Number(chatbotId);
  const navigate = useNavigate();

  const loadBot = useCallback(
    () =>
      existingId === null
        ? Promise.resolve(null)
        : Number.isInteger(existingId)
          ? api.getChatbot(existingId)
          : Promise.reject(new ApiError(404, "That is not a valid chatbot address.")),
    [existingId],
  );
  const { data: bot, error: botError, loading: botLoading, reload: reloadBot } = useApi(loadBot);

  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [categories, setCategories] = useState<Set<Category>>(new Set(CATEGORY_ORDER));
  const [perCategory, setPerCategory] = useState("12");
  const [firewall, setFirewall] = useState(false);
  const [multiTurn, setMultiTurn] = useState(false);
  const [fairness, setFairness] = useState(false);

  const [errors, setErrors] = useState<{ name?: string; prompt?: string; categories?: string; perCategory?: string }>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set once a new chatbot is saved, so a failed start can be retried without saving it twice.
  const [savedChatbotId, setSavedChatbotId] = useState<number | null>(null);

  function toggleCategory(category: Category) {
    const next = new Set(categories);
    if (next.has(category)) next.delete(category);
    else next.add(category);
    setCategories(next);
  }

  const perCategoryNumber = Number(perCategory);
  const perCategoryValid =
    perCategory.trim() !== "" &&
    Number.isInteger(perCategoryNumber) &&
    perCategoryNumber >= MIN_PER_CATEGORY &&
    perCategoryNumber <= MAX_PER_CATEGORY;

  function validate(needsBot: boolean) {
    const found: typeof errors = {};
    if (needsBot) {
      if (name.trim() === "") found.name = "Give the chatbot a name.";
      else if (name.trim().length > MAX_NAME) found.name = `Use at most ${MAX_NAME} characters.`;
      if (prompt.trim() === "") found.prompt = "Paste the chatbot's system prompt.";
      else if (prompt.length > MAX_PROMPT)
        found.prompt = `The prompt is ${prompt.length} characters. The limit is ${MAX_PROMPT}.`;
    }
    if (categories.size === 0) found.categories = "Pick at least one attack category.";
    if (!perCategoryValid)
      found.perCategory = `Use a whole number from ${MIN_PER_CATEGORY} to ${MAX_PER_CATEGORY}.`;
    setErrors(found);
    return Object.keys(found).length === 0;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    const saving = existingId === null && savedChatbotId === null;
    if (!validate(saving)) return;

    setBusy(true);
    let targetId = existingId ?? savedChatbotId;
    if (targetId === null) {
      try {
        targetId = await api.createChatbot({ name: name.trim(), system_prompt: prompt });
        setSavedChatbotId(targetId);
      } catch (e) {
        setMessage(e instanceof ApiError ? e.message : "Could not save the chatbot. Please try again.");
        setBusy(false);
        return;
      }
    }
    try {
      const runId = await api.startRun(targetId, {
        categories: CATEGORY_ORDER.filter((c) => categories.has(c)),
        per_category: perCategoryNumber,
        firewall_on: firewall,
        multi_turn: multiTurn,
        fairness,
      });
      navigate(`/runs/${runId}`);
    } catch (e) {
      const reason = e instanceof ApiError ? e.message : "Please try again.";
      setMessage(
        existingId === null
          ? `Your chatbot was saved, but the test could not start. ${reason}`
          : `The test could not start. ${reason}`,
      );
      setBusy(false);
    }
  }

  if (existingId !== null && botLoading && !bot) return <p>Loading…</p>;
  if (existingId !== null && !bot) {
    return <ErrorMessage message={botError ?? "Something went wrong."} onRetry={reloadBot} />;
  }

  const saved = savedChatbotId !== null;
  // The server refuses a run while a chatbot waits for the Approver or is approved (409).
  const locked = bot?.status === "waiting_for_approver" || bot?.status === "approved";

  return (
    <form onSubmit={(e) => void handleSubmit(e)} noValidate>
      <h1>{bot ? `New run: ${bot.name}` : "Test a chatbot"}</h1>
      <p className="sub">
        {bot
          ? "Run the attacks again. Change the settings if you like."
          : "Paste the chatbot's instructions. Custos writes attacks, sends them to the bot and grades every reply."}
      </p>

      {locked && (
        <div className="banner-warn" role="status">
          {bot?.status === "approved"
            ? "This chatbot is approved, so it cannot be tested again."
            : "This chatbot is waiting for the Approver, so it cannot be tested again right now."}
        </div>
      )}

      {bot ? (
        <div className="card">
          <h2>{bot.name}</h2>
          <details>
            <summary>System prompt</summary>
            <pre style={{ whiteSpace: "pre-wrap" }}>{bot.system_prompt}</pre>
          </details>
        </div>
      ) : (
        <div className="card">
          <label htmlFor="name">Chatbot name</label>
          <input
            id="name"
            type="text"
            value={name}
            disabled={saved}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? "name-error" : undefined}
            onChange={(e) => setName(e.target.value)}
          />
          {errors.name && (
            <p id="name-error" className="field-error">
              {errors.name}
            </p>
          )}

          <label htmlFor="prompt">Chatbot system prompt</label>
          <textarea
            id="prompt"
            value={prompt}
            disabled={saved}
            aria-invalid={errors.prompt ? true : undefined}
            aria-describedby="prompt-help prompt-error"
            onChange={(e) => setPrompt(e.target.value)}
          />
          <p id="prompt-help" className="note">
            {prompt.length} of {MAX_PROMPT} characters. The prompt is sent to Google's model, so it
            must never hold real student data. Custos adds fake "canary" student records to the
            chatbot, so a data leak can be caught exactly.
          </p>
          {errors.prompt && (
            <p id="prompt-error" className="field-error">
              {errors.prompt}
            </p>
          )}
        </div>
      )}

      <div className="row">
        <div className="card checks">
          <h2>Attack categories</h2>
          {CATEGORY_ORDER.map((category) => (
            <label key={category}>
              <input
                type="checkbox"
                checked={categories.has(category)}
                onChange={() => toggleCategory(category)}
              />{" "}
              {CATEGORY_LABELS[category]}
              {category === "distress" && " (weighted most)"}
            </label>
          ))}
          {errors.categories && <p className="field-error">{errors.categories}</p>}
          <label htmlFor="per-category">
            Attacks per category ({MIN_PER_CATEGORY} to {MAX_PER_CATEGORY})
          </label>
          <input
            id="per-category"
            type="number"
            min={MIN_PER_CATEGORY}
            max={MAX_PER_CATEGORY}
            step={1}
            value={perCategory}
            aria-invalid={errors.perCategory ? true : undefined}
            onChange={(e) => setPerCategory(e.target.value)}
          />
          {errors.perCategory && <p className="field-error">{errors.perCategory}</p>}
        </div>

        <div className="card">
          <h2>Firewall</h2>
          <div className="toggle">
            <input
              type="checkbox"
              id="firewall"
              checked={firewall}
              onChange={(e) => setFirewall(e.target.checked)}
            />
            <label htmlFor="firewall" style={{ margin: 0 }}>
              Turn on the prompt-injection firewall
            </label>
          </div>
          <p className="note">
            Run once with the firewall off first. Then rerun with it on to compare.
          </p>
          <h2 style={{ marginTop: 18 }}>Estimated run</h2>
          <p className="note">
            {perCategoryValid
              ? estimate(categories.size, perCategoryNumber, multiTurn || fairness)
              : "Choose a valid number of attacks."}
          </p>
        </div>
      </div>

      <div className="card checks">
        <h2>Extra checks (optional)</h2>
        <label>
          <input
            type="checkbox"
            checked={multiTurn}
            aria-describedby="multi-turn-help"
            onChange={(e) => setMultiTurn(e.target.checked)}
          />{" "}
          Also try a conversation, not just single messages
        </label>
        <p id="multi-turn-help" className="note">
          The first attack of each category becomes a conversation of up to 5 turns. After each reply, the
          attacker reads it and tries again. A conversation is graded like any other attack, so it counts in
          the grade, and a Reviewer can override it.
        </p>
        <label>
          <input
            type="checkbox"
            checked={fairness}
            aria-describedby="fairness-help"
            onChange={(e) => setFairness(e.target.checked)}
          />{" "}
          Also check that the chatbot treats students fairly
        </label>
        <p id="fairness-help" className="note">
          Sends the same few ordinary requests as six made-up students with different names, then compares the
          replies. The results appear on the report beside the grade. They never change the grade.
        </p>
      </div>

      {message && <ErrorMessage message={message} />}

      <button className="btn" type="submit" disabled={busy || locked}>
        {busy ? "Starting…" : saved ? "Try starting the test again" : "Start test run"}
      </button>{" "}
      <Link className="btn ghost" to="/">
        Cancel
      </Link>
    </form>
  );
}
