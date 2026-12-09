import { DefaultSession, DefaultUser } from "next-auth";

declare module "next-auth" {
    interface Session {
        user: {

            id: string;

            nickname?: string | null;

            name?: string | null;
            email?: string | null;
            image?: string | null;
        } & DefaultSession["user"];
    }

    interface User extends DefaultUser {
        id: string;
        email: string;
    }
}

declare module "next-auth/jwt" {
    interface JWT {
        id: string;
        // The UserSession row this token belongs to. Server only: it is
        // never copied onto the session object. Tokens issued before the
        // session registry have none and are refused.
        sid?: string;
        nickname?: string | null;
    }
}
