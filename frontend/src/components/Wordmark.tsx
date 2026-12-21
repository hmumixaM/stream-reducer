import { Link } from "react-router-dom";

export function Wordmark() {
  return (
    <Link to="/" className="wordmark">
      <svg aria-hidden="true" width="34" height="34" viewBox="0 0 34 34" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="3.4">
        <path d="M3 15v4m5.6-10v16m5.6-22v28m5.6-21v14m5.6-11v8m5.6-5v2" />
      </svg>
      Stream Reducer
    </Link>
  );
}
