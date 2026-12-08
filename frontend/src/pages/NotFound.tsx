import { Link } from "react-router-dom";

export default function NotFound() {
  return (
    <div className="card">
      <h1>Page not found</h1>
      <p className="sub">There is nothing at this address.</p>
      <Link className="btn" to="/">
        Back to the dashboard
      </Link>
    </div>
  );
}
