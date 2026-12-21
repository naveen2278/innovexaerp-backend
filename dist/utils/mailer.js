import nodemailer from 'nodemailer';
import { ENV } from '../config/env.js';

export const FIXED_SENDER_EMAIL = 'innovexa.in@gmail.com';

function escapeHtml(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildWelcomeEmailContent({
  fullName,
  employeeCode,
  username,
  temporaryPassword,
  role,
  departmentCode,
  designationCode,
  employmentType = 'PERMANENT',
  dateOfJoining,
  email,
}) {
  const loginUrl = `${ENV.appUrl}/erp/login`;
  const roleLabel =
    role === 'TELECALLING'
      ? 'Telecalling Employee'
      : role === 'DATA_ENTRY'
      ? 'Data Entry Employee'
      : 'Marketing Employee';
  const isTemporary = employmentType === 'TEMPORARY';
  const joinedStr = dateOfJoining
    ? new Date(dateOfJoining).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    : new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  const subject = `Welcome to DATA BANK (Innovexa) — Your ${isTemporary ? 'Temporary Employee ' : ''}Account (${employeeCode})`;

  const text = [
    `Dear ${fullName},`,
    '',
    `Welcome to Innovexa! Your DATA BANK ERP ${isTemporary ? 'Temporary Employee ' : 'employee '}account has been created.`,
    '',
    `Account Details:`,
    `- Employee ID: ${employeeCode}`,
    `- Employment Type: ${isTemporary ? 'Temporary Employee' : 'Permanent Employee'}`,
    `- Role: ${roleLabel}`,
    ...(departmentCode ? [`- Department: ${departmentCode.replace(/_/g, ' ')}`] : []),
    ...(designationCode ? [`- Designation: ${designationCode.replace(/_/g, ' ')}`] : []),
    `- Date of Joining: ${joinedStr}`,
    '',
    `Login Credentials:`,
    `- Portal URL: ${loginUrl}`,
    `- Username: ${username}`,
    `- ${isTemporary ? 'Temporary Password' : 'Default Password'}: ${temporaryPassword}`,
    '',
    isTemporary
      ? `Please use these credentials to sign in. Note: Temporary Employee accounts cannot change their password.`
      : `For your security, please update your default password after your first login (or from your Profile page).`,
    '',
    `Best regards,`,
    `Innovexa — DATA BANK Administration`,
    `${FIXED_SENDER_EMAIL}`,
  ].join('\n');

  const html = `
  <div style="font-family:Poppins,Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;background:#f8fafc;padding:24px;border-radius:14px;color:#0f172a;">
    <div style="background:linear-gradient(135deg,#1e3a8a,#7c3aed);padding:22px 24px;border-radius:12px;color:#ffffff;">
      <h2 style="margin:0;font-size:20px;letter-spacing:.03em;">DATA BANK — Innovexa</h2>
      <p style="margin:4px 0 0;font-size:13px;opacity:.9;">${isTemporary ? 'Temporary Employee Onboarding &amp; Credentials' : 'Employee Onboarding &amp; Portal Credentials'}</p>
    </div>
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:22px 24px;margin-top:16px;">
      <p style="margin:0 0 12px;font-size:15px;">Dear <strong>${escapeHtml(fullName)}</strong>,</p>
      <p style="margin:0 0 16px;font-size:14px;color:#334155;line-height:1.6;">
        Welcome to <strong>Innovexa</strong>! Your ${isTemporary ? '<strong>Temporary Employee</strong> ' : ''}account on the <strong>DATA BANK</strong> management portal is ready.
      </p>
      <table style="width:100%;border-collapse:collapse;font-size:13.5px;margin-bottom:18px;">
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;width:40%;">Employee ID</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-weight:700;">${escapeHtml(employeeCode)}</td></tr>
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;">Employment Type</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-weight:600;">${isTemporary ? 'Temporary Employee' : 'Permanent Employee'}</td></tr>
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;">Role</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-weight:600;">${escapeHtml(roleLabel)}</td></tr>
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;">Date of Joining</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;">${escapeHtml(joinedStr)}</td></tr>
      </table>
      <div style="background:#f1f5f9;border-left:4px solid #7c3aed;border-radius:8px;padding:14px 16px;margin-bottom:18px;">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#475569;margin-bottom:8px;">Your Login Credentials</div>
        <div style="font-size:14px;margin-bottom:5px;"><strong>Portal URL:</strong> <a href="${escapeHtml(loginUrl)}" style="color:#2563eb;">${escapeHtml(loginUrl)}</a></div>
        <div style="font-size:14px;margin-bottom:5px;"><strong>Username:</strong> <code>${escapeHtml(username)}</code></div>
        <div style="font-size:14px;"><strong>${isTemporary ? 'Temporary Password' : 'Default Password'}:</strong> <code>${escapeHtml(temporaryPassword)}</code></div>
      </div>
      <p style="margin:0 0 18px;font-size:13px;color:#475569;">
        ${isTemporary ? 'Please sign in with these credentials. Note that Temporary Employees cannot change their password.' : 'Please change your default password after logging in for the first time.'}
      </p>
      <a href="${escapeHtml(loginUrl)}" style="display:inline-block;padding:11px 22px;background:linear-gradient(135deg,#2563eb,#7c3aed);color:#ffffff;text-decoration:none;border-radius:10px;font-weight:600;font-size:14px;">
        Sign In to DATA BANK
      </a>
    </div>
    <p style="margin:14px 0 0;font-size:12px;color:#64748b;text-align:center;">
      Sent from ${FIXED_SENDER_EMAIL} · Innovexa DATA BANK ERP
    </p>
  </div>`;

  const mailtoUrl = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;

  return { from: FIXED_SENDER_EMAIL, to: email, subject, text, html, mailtoUrl, gmailUrl };
}

export function buildJobRegistrationEmailContent({
  fullName,
  requestCode,
  email,
  mobile,
  city = '',
  district = '',
  state = '',
  country = 'India',
  postalCode = '',
}) {
  const locationText = [city, district, state, country, postalCode ? `PIN ${postalCode}` : '']
    .filter(Boolean)
    .join(', ');
  const subject = `Innovexa — Data Entry Job Registration Received (${requestCode})`;

  const text = [
    `Dear ${fullName},`,
    '',
    `You have successfully registered for the Data Entry job at Innovexa.`,
    `Please wait for some time — our team is reviewing your application and will get back to you shortly.`,
    '',
    `Registration Details:`,
    `- Request ID: ${requestCode}`,
    `- Applied Role: Data Entry`,
    `- Email: ${email}`,
    `- Mobile: ${mobile}`,
    ...(locationText ? [`- Location: ${locationText}`] : []),
    '',
    `Once your application is approved by our team, you will receive another email with your Employee ID, Username, and Temporary Password.`,
    '',
    `Best regards,`,
    `Innovexa — DATA BANK Administration`,
    `${FIXED_SENDER_EMAIL}`,
  ].join('\n');

  const html = `
  <div style="font-family:Poppins,Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;background:#f8fafc;padding:24px;border-radius:14px;color:#0f172a;">
    <div style="background:linear-gradient(135deg,#2563eb,#7c3aed);padding:22px 24px;border-radius:12px;color:#ffffff;">
      <h2 style="margin:0;font-size:20px;letter-spacing:.03em;">Innovexa — Job Registration</h2>
      <p style="margin:4px 0 0;font-size:13px;opacity:.9;">Data Entry Application Confirmation</p>
    </div>
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:22px 24px;margin-top:16px;">
      <p style="margin:0 0 12px;font-size:15px;">Dear <strong>${escapeHtml(fullName)}</strong>,</p>
      <p style="margin:0 0 16px;font-size:14px;color:#334155;line-height:1.6;">
        You have registered for the <strong>Data Entry</strong> job at <strong>Innovexa</strong>. Please wait for some time — our team is reviewing your application and will get back to you shortly.
      </p>
      <table style="width:100%;border-collapse:collapse;font-size:13.5px;margin-bottom:18px;">
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;width:40%;">Request ID</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-weight:700;">${escapeHtml(requestCode)}</td></tr>
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;">Applied Role</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-weight:600;">Data Entry</td></tr>
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;">Mobile</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;">${escapeHtml(mobile)}</td></tr>
        ${locationText ? `<tr><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;">Location</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;">${escapeHtml(locationText)}</td></tr>` : ''}
      </table>
      <div style="background:#f1f5f9;border-left:4px solid #7c3aed;border-radius:8px;padding:12px 15px;font-size:13px;color:#475569;line-height:1.5;">
        Once approved by Admin, you will receive your <strong>Employee ID</strong>, <strong>Username</strong>, and <strong>Temporary Password</strong> by email.
      </div>
    </div>
    <p style="margin:14px 0 0;font-size:12px;color:#64748b;text-align:center;">
      Sent from ${FIXED_SENDER_EMAIL} · Innovexa DATA BANK ERP
    </p>
  </div>`;

  const mailtoUrl = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;

  return { from: FIXED_SENDER_EMAIL, to: email, subject, text, html, mailtoUrl, gmailUrl };
}

async function deliverEmail(emailData, { successMessage, fallbackMessage }) {
  if (!ENV.smtpPass) {
    return {
      sent: false,
      mode: 'smtp_not_configured',
      message: fallbackMessage,
      ...emailData,
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: ENV.smtpHost,
      port: ENV.smtpPort,
      secure: ENV.smtpPort === 465,
      auth: {
        user: FIXED_SENDER_EMAIL,
        pass: ENV.smtpPass,
      },
    });

    const info = await transporter.sendMail({
      from: `"Innovexa DATA BANK" <${FIXED_SENDER_EMAIL}>`,
      to: emailData.to,
      subject: emailData.subject,
      text: emailData.text,
      html: emailData.html,
    });

    return {
      sent: true,
      mode: 'smtp',
      messageId: info.messageId,
      message: successMessage,
      ...emailData,
    };
  } catch (err) {
    return {
      sent: false,
      mode: 'smtp_error',
      message: `Email delivery failed: ${err.message}`,
      ...emailData,
    };
  }
}

export async function sendJobRegistrationEmail(payload) {
  const emailData = buildJobRegistrationEmailContent(payload);
  return deliverEmail(emailData, {
    successMessage: `Registration confirmation email sent from ${FIXED_SENDER_EMAIL} to ${emailData.to}.`,
    fallbackMessage: 'Registration saved. Configure SMTP_PASS in backend/.env to send confirmation emails automatically.',
  });
}

export function buildJobRemovalEmailContent({
  fullName,
  requestCode,
  email,
  reason = '',
  actionType = 'REMOVED',
}) {
  const isRejected = actionType === 'REJECTED';
  const subject = isRejected
    ? `Innovexa — Update on Your Data Entry Job Application (${requestCode})`
    : `Innovexa — Your Data Entry Job Application Was Removed (${requestCode})`;

  const headline = isRejected
    ? 'Application Status Update'
    : 'Application Removed';
  const bodyLead = isRejected
    ? `Thank you for applying for the Data Entry role at Innovexa. After careful review, your application (${requestCode}) has been rejected / not shortlisted at this time.`
    : `This is to inform you that your Data Entry job application (${requestCode}) at Innovexa has been removed from our active Job Request queue.`;

  const text = [
    `Dear ${fullName},`,
    '',
    bodyLead,
    ...(reason ? ['', `Remarks: ${reason}`] : []),
    '',
    `We appreciate your interest in Innovexa and wish you all the best. You may apply again in the future when new openings are available.`,
    '',
    `Best regards,`,
    `Innovexa — DATA BANK Administration`,
    `${FIXED_SENDER_EMAIL}`,
  ].join('\n');

  const html = `
  <div style="font-family:Poppins,Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;background:#f8fafc;padding:24px;border-radius:14px;color:#0f172a;">
    <div style="background:linear-gradient(135deg,#dc2626,#7c3aed);padding:22px 24px;border-radius:12px;color:#ffffff;">
      <h2 style="margin:0;font-size:20px;letter-spacing:.03em;">Innovexa — Job Application</h2>
      <p style="margin:4px 0 0;font-size:13px;opacity:.9;">${escapeHtml(headline)}</p>
    </div>
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:22px 24px;margin-top:16px;">
      <p style="margin:0 0 12px;font-size:15px;">Dear <strong>${escapeHtml(fullName)}</strong>,</p>
      <p style="margin:0 0 16px;font-size:14px;color:#334155;line-height:1.6;">
        ${escapeHtml(bodyLead)}
      </p>
      ${
        reason
          ? `<div style="background:#fef2f2;border-left:4px solid #ef4444;border-radius:8px;padding:12px 15px;font-size:13px;color:#7f1d1d;margin-bottom:16px;"><strong>Remarks:</strong> ${escapeHtml(reason)}</div>`
          : ''
      }
      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.5;">
        We appreciate your interest in Innovexa and wish you success ahead.
      </p>
    </div>
    <p style="margin:14px 0 0;font-size:12px;color:#64748b;text-align:center;">
      Sent from ${FIXED_SENDER_EMAIL} · Innovexa DATA BANK ERP
    </p>
  </div>`;

  const mailtoUrl = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;

  return { from: FIXED_SENDER_EMAIL, to: email, subject, text, html, mailtoUrl, gmailUrl };
}

export async function sendJobRemovalEmail(payload) {
  const emailData = buildJobRemovalEmailContent(payload);
  return deliverEmail(emailData, {
    successMessage: `Application update email sent from ${FIXED_SENDER_EMAIL} to ${emailData.to}.`,
    fallbackMessage: 'Application removed. Configure SMTP_PASS in backend/.env to send notification emails automatically.',
  });
}

export async function sendEmployeeWelcomeEmail(payload) {
  const emailData = buildWelcomeEmailContent(payload);
  return deliverEmail(emailData, {
    successMessage: `Welcome email sent from ${FIXED_SENDER_EMAIL} to ${emailData.to}.`,
    fallbackMessage: 'Employee saved. Add your Gmail App Password (SMTP_PASS) in backend/.env to send emails automatically from innovexa.in@gmail.com.',
  });
}
