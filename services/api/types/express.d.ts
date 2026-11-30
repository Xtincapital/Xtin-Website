// What this API's middleware adds to Express's Request.
import "express";

declare global {
    namespace Express {
        /** Set by middlewares/auth.ts `authenticate` (and the optional-auth variant). */
        interface AuthUser {
            /** users.id when a profile row exists, otherwise the Supabase auth id. */
            userId: string;
            /** Supabase auth user id (auth.users.id). */
            authId: string;
            email?: string;
            first_name?: string;
            last_name?: string;
            phone_number?: string;
        }

        interface Request {
            /**
             * The signed-in user. Present on every route behind `authenticate`;
             * routes with optional auth must check it (`req.user?.…`).
             */
            user: AuthUser;
            /** /api/v1 request id (modules/backtest/v1/http.ts). */
            requestId?: string;
            /** Raw body, kept only for the Razorpay webhook signature check (app.ts). */
            rawBody?: Buffer;
            /** Bearer token on /mcp (modules/mcp/routes.ts). */
            mcpToken?: string;
        }
    }
}

export {};
