export const isFormGatePending = user => user?.formGateEnabled === true && user?.registrationFormStatus !== 'verified' && !(Number(user?.adminManualActivatedAt)>0 && user?.pendingApproval===false);
