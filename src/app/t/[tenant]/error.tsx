"use client";

export default function TenantError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="error" role="alert">
      <strong>Something went wrong.</strong> The problem was logged. <button onClick={reset}>Try again</button>
    </div>
  );
}
