import { NextRequest, NextResponse } from "next/server";
import {
  SESSION_STATUS,
  getSessionState,
  getSessionValue,
  setSessionCookie,
} from "@/lib/auth";

export async function GET(request: NextRequest) {
  try {
    const { user, status, renewed } = await getSessionState(request);
    if (!user) {
      // Tell the client whether it is worth asking again. "No cookie" is
      // final; a cookie whose row was not found can be a momentary miss
      // (a read that raced the write, a session that is being extended), so
      // the client retries briefly before signing the listener out.
      return NextResponse.json(
        {
          error: "Not authenticated.",
          reason:
            status === SESSION_STATUS.MISSING ? "no_session" : "session_not_found",
        },
        { status: 401 }
      );
    }

    const response = NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        created_at: user.created_at,
        tos_accepted_at: user.tos_accepted_at,
        privacy_accepted_at: user.privacy_accepted_at,
        terms_version: user.terms_version,
        privacy_version: user.privacy_version,
        age_attested_at: user.age_attested_at,
      },
      session: { expiresAt: user.expires_at },
    });

    // The session in Neon Auth slides forward as it is used; refresh the
    // browser cookie so it expires with the session, not before it. Only do
    // this when the session actually moved: rewriting the cookie on every
    // check lets an older in-flight response overwrite the value a newer
    // sign-in just stored, which reads as an intermittent lost session.
    const sessionValue = getSessionValue(request);
    if (renewed && sessionValue) {
      setSessionCookie(response, sessionValue, user.expires_at);
    }

    return response;
  } catch (error) {
    console.error("Auth check error:", error);
    // 503, not 500: the cookie may still be fine, so the client should retry
    // instead of treating this as a confirmed sign-out.
    return NextResponse.json(
      { error: "Unable to verify session.", retryable: true },
      { status: 503, headers: { "Retry-After": "1" } }
    );
  }
}
