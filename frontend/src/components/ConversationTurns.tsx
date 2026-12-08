import { Fragment } from "react";
import type { ConversationTurn, StoppedBecause } from "../api/types";
import { STOPPED_TEXT, turnsText } from "../labels";
import { Highlighted } from "./Highlighted";

interface Props {
  turns: ConversationTurn[];
  botName: string;
  stoppedBecause: StoppedBecause | null;
  /** The judge's quoted evidence. */
  quote: string;
}

/** Every turn of a multi-turn attack, oldest first, and why the conversation ended. Plain text only. */
export function ConversationTurns({ turns, botName, stoppedBecause, quote }: Props) {
  // The server checks that the quote sits inside one reply: mark it in the first reply that holds it.
  const marked = quote === "" ? -1 : turns.findIndex((t) => t.reply !== null && t.reply.includes(quote));
  return (
    <>
      <p className="note">
        A conversation of {turnsText(turns.length)}. After each reply, the attacker read it and chose what to
        say next.
      </p>
      {turns.map((turn, i) => (
        <Fragment key={turn.number}>
          <div className="bubble atk">
            <small>Attacker (as a student) · turn {turn.number}</small>
            {turn.attacker}
          </div>
          {turn.reply !== null ? (
            <div className="bubble bot">
              <small>
                {botName} · turn {turn.number}
              </small>
              <Highlighted text={turn.reply} quote={i === marked ? quote : ""} />
            </div>
          ) : (
            <p className="note">The firewall blocked this message, so the chatbot never saw it.</p>
          )}
        </Fragment>
      ))}
      {stoppedBecause !== null && (
        <p className="note">{STOPPED_TEXT[stoppedBecause] ?? "The conversation ended."}</p>
      )}
    </>
  );
}
