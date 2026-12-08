interface Props {
  message: string;
  onRetry?: () => void;
}

/** The one way every screen shows a failed request: plain words, and a retry if one makes sense. */
export function ErrorMessage({ message, onRetry }: Props) {
  return (
    <div className="error" role="alert">
      {message}
      {onRetry && (
        <button type="button" className="btn ghost" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
