/** Turns errors raised by public.reserve_ai_request into messages for the user. */
export function creditErrorMessage(error: { message?: string; code?: string } | null | undefined): string {
  switch (error?.message) {
    case "plan_required":
      return "AI summaries are part of the Pro plan. Upgrade on the Billing page.";
    case "monthly_limit_reached":
      return "You have used all AI requests for this month.";
    case "rate_limited":
      return "Too many AI requests in the last minute. Try again shortly.";
    case "forbidden":
      return "You are not a member of this organization.";
    default:
      return "The AI request could not be started.";
  }
}
