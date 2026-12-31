import { AuthShell } from "@/components/auth/auth-shell";
import { LoginForm } from "@/components/auth/login-form";
import { redirectIfAuthenticated } from "@/lib/auth-server";
import { env } from "@/lib/env";
import { getSignUpStatus } from "@/lib/sign-up-policy";

export default async function LoginPage() {
    await redirectIfAuthenticated();
    const signUp = await getSignUpStatus();

    return (
        <AuthShell>
            <LoginForm
                registrationEnabled={signUp.open}
                showTerms={env.IS_HOSTED}
            />
        </AuthShell>
    );
}
