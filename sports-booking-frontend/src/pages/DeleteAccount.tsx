import { cleanPhoneInput } from '@/lib/phone';
import { useState } from 'react';
import AppLogo from '../components/AppLogo';
import { api } from '../services/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Trash2, AlertTriangle } from 'lucide-react';

export default function DeleteAccount() {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [confirmStep, setConfirmStep] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!confirmStep) {
      setConfirmStep(true);
      return;
    }

    setLoading(true);
    try {
      await api.deleteAccount({ phone, password, reason: reason || undefined });
      setSuccess(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete account';
      setError(msg);
      setConfirmStep(false);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-danger-soft to-warning-soft flex items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardContent className="p-6">
          <div className="text-center mb-6">
            <div className="w-16 h-16 mx-auto mb-3"><AppLogo size={64} /></div>
            <h1 className="text-xl font-bold text-text"><span className="text-danger">Elite</span> Turf Booking</h1>
            <h2 className="text-lg font-semibold text-danger mt-2">Delete Account</h2>
            <p className="text-sm text-muted mt-1">
              Permanently delete your Elite Turf Booking account and all associated data
            </p>
          </div>

          {success ? (
            <div className="text-center py-4">
              <div className="w-12 h-12 bg-success-soft rounded-full flex items-center justify-center mx-auto mb-3">
                <Trash2 className="text-primary" size={24} />
              </div>
              <div className="text-primary font-semibold mb-2">Account scheduled for deletion</div>
              <p className="text-sm text-muted">
                Your data will be retained for 90 days. If you log back in within that period, your account will be restored automatically. After 90 days, your phone number and email will be permanently removed.
              </p>
            </div>
          ) : (
            <>
              <div className="bg-warning-soft border border-warning/40 rounded-lg p-3 mb-4">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="text-warning flex-shrink-0 mt-0.5" size={18} />
                  <div className="text-sm text-warning">
                    <strong>Warning:</strong> Deleting your account will schedule permanent removal of:
                    <ul className="list-disc ml-4 mt-1 space-y-0.5">
                      <li>Your profile and personal information</li>
                      <li>Game history and statistics</li>
                      <li>Payment records</li>
                      <li>Player of the Day votes and achievements</li>
                      <li>All photos and preferences</li>
                    </ul>
                    <p className="mt-2 font-medium">Your data is kept for 90 days. Log back in within 90 days to restore your account.</p>
                  </div>
                </div>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-text mb-1">Phone Number</label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => { setPhone(cleanPhoneInput(e.target.value)); setConfirmStep(false); }}
                    className="w-full border rounded-lg px-3 py-2 text-sm"
                    placeholder="Enter your registered phone number"
                    required
                    disabled={loading}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-text mb-1">Password</label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setConfirmStep(false); }}
                    className="w-full border rounded-lg px-3 py-2 text-sm"
                    placeholder="Enter your password"
                    required
                    disabled={loading}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-text mb-1">Reason (optional)</label>
                  <textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="w-full border rounded-lg px-3 py-2 text-sm resize-none"
                    placeholder="Tell us why you're leaving (optional)"
                    rows={3}
                    disabled={loading}
                  />
                </div>

                {error && <p className="text-danger text-sm">{error}</p>}

                {confirmStep && (
                  <div className="bg-danger-soft border border-danger/40 rounded-lg p-3 text-center">
                    <p className="text-sm text-danger font-medium">
                      Are you sure? Click "Delete My Account" again to confirm. Your data will be kept for 90 days before permanent removal.
                    </p>
                  </div>
                )}

                <Button
                  type="submit"
                  className={`w-full ${confirmStep ? 'bg-danger hover:bg-danger/90' : 'bg-danger hover:bg-danger'}`}
                  disabled={loading}
                >
                  {loading ? 'Deleting...' : confirmStep ? 'Confirm Delete My Account' : 'Delete My Account'}
                </Button>
              </form>
            </>
          )}

          <div className="mt-6 pt-4 border-t text-center">
            <p className="text-xs text-muted">
              Need help? Contact us at support@turfbooking.app
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
