'use client';

import React from 'react';
import { usePortal } from '@/lib/portal-context';
import RegistrationView from '@/features/profile/components/RegistrationView';

export default function RegistrationPage() {
  const {
    state,
    companyForm,
    setCompanyForm,
    handleCompanySubmit,
    saveRegistrationDraft,
    submitRegistrationForm,
    profileHook
  } = usePortal();

  return (
    <RegistrationView
      state={state}
      companyForm={companyForm}
      setCompanyForm={setCompanyForm}
      handleCompanySubmit={handleCompanySubmit}
      // Held to the supplier the form was filled for (issue #373).
      saveDraft={saveRegistrationDraft}
      submitRegistration={submitRegistrationForm}
      requestBankChange={profileHook.requestBankChange}
    />
  );
}
