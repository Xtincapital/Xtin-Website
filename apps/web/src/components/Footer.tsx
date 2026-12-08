import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import newsletterService from '../services/newsletterService';
import { BACKEND_URL } from '../config/env';
import { COMPANY, companyAddress } from '../constants/company';
import { Send, Sun, Moon } from 'lucide-react';
import InstallAppButton from './InstallAppButton';
import FooterWordmark from './FooterWordmark';

const SOCIALS = [
  { name: 'Telegram', href: 'https://t.me/MarketXtin', label: 'Xtin Capital on Telegram (opens in a new tab)', path: 'M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z' },
  { name: 'Instagram', href: 'https://www.instagram.com/xtin_capital/', label: 'Xtin Capital on Instagram (opens in a new tab)', path: 'M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z' },
  { name: 'LinkedIn', href: 'https://www.linkedin.com/in/xtin-capital-62b987326/', label: 'Xtin Capital on LinkedIn (opens in a new tab)', path: 'M19 0h-14c-2.761 0-5 2.239-5 5v14c0 2.761 2.239 5 5 5h14c2.762 0 5-2.239 5-5v-14c0-2.761-2.238-5-5-5zm-11 19h-3v-11h3v11zm-1.5-12.268c-.966 0-1.75-.79-1.75-1.764s.784-1.764 1.75-1.764 1.75.79 1.75 1.764-.783 1.764-1.75 1.764zm13.5 12.268h-3v-5.604c0-3.368-4-3.113-4 0v5.604h-3v-11h3v1.765c1.396-2.586 7-2.777 7 2.476v6.759z' },
  { name: 'Facebook', href: 'https://www.facebook.com/profile.php?id=61565142854720', label: 'Xtin Capital on Facebook (opens in a new tab)', path: 'M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z' },
  { name: 'YouTube', href: 'https://www.youtube.com/@XtinCapital', label: 'Xtin Capital on YouTube (opens in a new tab)', path: 'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z' },
  { name: 'X', href: 'https://x.com/XtinCapital', label: 'Xtin Capital on X (Twitter) (opens in a new tab)', path: 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z' },
];

const FOOTER_COLUMNS: { title: string; links: { label: string; to: string }[] }[] = [
  {
    title: 'Products',
    links: [
      { label: 'Algorithms', to: '/algos' },
      { label: 'Backtest', to: '/backtest' },
      { label: 'Tools', to: '/tools' },
      { label: 'Learn', to: '/learn' },
      { label: 'Journal', to: '/journal' },
      { label: 'Fundakamental', to: '/fundakamental' },
      { label: 'Gini AI', to: '/gini' },
      { label: 'Newsletter', to: '/newsletter' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'About', to: '/about' },
      { label: 'Terms of Service', to: '/terms' },
      { label: 'Privacy Policy', to: '/privacy' },
      { label: 'Refund & Cancellation', to: '/refund-policy' },
      { label: 'Shipping & Delivery', to: '/shipping-policy' },
      { label: 'Algorithm Terms', to: '/algo-terms' },
    ],
  },
];

const linkClass = 'text-[#b1b3b8] transition duration-200 hover:text-brand';
const headingClass = 'mb-4 text-xs font-bold uppercase tracking-[0.16em] text-white';
const pillBase = 'inline-flex min-h-[44px] items-center rounded-full px-5 text-sm font-semibold transition duration-200';

const Footer = () => {
  const [showHelpCenter, setShowHelpCenter] = useState(false);
  
  const { user } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phone: '',
    subject: '',
    message: ''
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<any>(null);
  const [errorMessage, setErrorMessage] = useState('');

  // Newsletter subscription state
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterLoading, setNewsletterLoading] = useState(false);
  const [newsletterMessage, setNewsletterMessage] = useState('');
  const [newsletterIsError, setNewsletterIsError] = useState(false);

  const handleInputChange = (e: any) => {
    const { name, value } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: value
    }));
  };

  const handleSubmit = async (e: any) => {
    e.preventDefault();
    setIsSubmitting(true);
    setSubmitStatus(null);

    try {
      // Save to database
      const response = await fetch(`${BACKEND_URL}/api/help/contact`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: formData.name,
          email: formData.email,
          phone: formData.phone,
          subject: formData.subject,
          message: formData.message
        })
      });

      if (!response.ok) {
        // Read the body once — calling .json() then .text() throws "body stream already read"
        const errorText = await response.text();
        let errorMessage = 'Failed to submit your message. Please try again.';
        try {
          const errorData = JSON.parse(errorText);
          errorMessage = errorData.message || errorData.error || errorMessage;
        } catch {
          // Non-JSON error body; keep the generic message
        }
        console.error('Response error:', response.status, errorText);
        throw new Error(errorMessage);
      }

      const responseData = await response.json();
      console.log('Form saved to database successfully:', responseData);

      setSubmitStatus('success');
      setErrorMessage('');
      setFormData({
        name: '',
        email: '',
        phone: '',
        subject: '',
        message: ''
      });

      // Auto close success message after 3 seconds
      setTimeout(() => {
        setSubmitStatus(null);
        setErrorMessage('');
      }, 3000);
    } catch (error: any) {
      console.error('Error:', error);
      setSubmitStatus('error');
      setErrorMessage(error.message || 'Failed to send message. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleNewsletterSubscribe = async () => {
    const emailRegex = /\S+@\S+\.\S+/;
    if (!newsletterEmail || !emailRegex.test(newsletterEmail)) {
      setNewsletterMessage('Please enter a valid email address.');
      setNewsletterIsError(true);
      return;
    }
    setNewsletterLoading(true);
    setNewsletterMessage('');
    setNewsletterIsError(false);
    try {
      await newsletterService.subscribeToNewsletter(newsletterEmail);
      setNewsletterEmail('');
      setNewsletterMessage('Thank you for subscribing!');
      setNewsletterIsError(false);
    } catch (err) {
      console.error('Subscription error:', err);
      setNewsletterMessage('Error: Could not subscribe. Please try again.');
      setNewsletterIsError(true);
    } finally {
      setNewsletterLoading(false);
    }
  };

  return (
    <footer
      aria-labelledby="site-footer-heading"
      className="relative overflow-hidden rounded-t-[28px] bg-[#131417] text-[#b1b3b8] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09)] sm:rounded-t-[40px]"
    >
      <h2 id="site-footer-heading" className="sr-only">Site footer</h2>
      <div className="mx-auto max-w-7xl px-5 pt-12 sm:px-8 sm:pt-16 lg:px-12">
        {/* Top: brand + three link columns. Phones: 2 across and tablets: 3 across, brand full width above them. */}
        <div className="grid grid-cols-2 gap-x-5 gap-y-10 md:grid-cols-3 md:gap-10 lg:grid-cols-5">
          <div className="col-span-2 flex flex-col gap-5 md:col-span-3 lg:col-span-2">
            <Link to="/" aria-label="Xtin Capital home" className="flex w-fit items-center gap-3">
              <img src="/icons/icon-192.png" alt="" width={48} height={48} className="h-12 w-12 rounded-xl" />
              <span className="text-2xl font-extrabold tracking-tight text-white">
                Xtin <span className="text-brand">Capital</span>
              </span>
            </Link>
            <p className="text-base font-medium text-white">One World One Currency</p>
            <div className="flex flex-wrap gap-2.5">
              {user ? (
                <Link to="/dashboard" className={`${pillBase} bg-brand-fill text-white hover:bg-brand-hover`}>
                  Go to dashboard
                </Link>
              ) : (
                <>
                  <Link to="/login" className={`${pillBase} border border-white/20 text-white hover:border-white/40 hover:bg-white/5`}>
                    Sign in
                  </Link>
                  <Link to="/signup" className={`${pillBase} bg-brand-fill text-white hover:bg-brand-hover`}>
                    Create your account
                  </Link>
                </>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {SOCIALS.map((s) => (
                <a
                  key={s.name}
                  href={s.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={s.label}
                  className="grid h-10 w-10 place-items-center rounded-full bg-white/[0.06] text-[#b1b3b8] transition duration-200 hover:-translate-y-0.5 hover:bg-brand-fill hover:text-white"
                >
                  <svg aria-hidden="true" className="h-[18px] w-[18px]" fill="currentColor" viewBox="0 0 24 24">
                    <path d={s.path} />
                  </svg>
                </a>
              ))}
            </div>
          </div>

          {FOOTER_COLUMNS.map((col) => (
            <div key={col.title}>
              <h3 className={headingClass}>{col.title}</h3>
              <ul className="space-y-2.5 text-sm">
                {col.links.map((l) => (
                  <li key={l.to}>
                    <Link to={l.to} className={linkClass}>{l.label}</Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}

          <div>
            <h3 className={headingClass}>Support</h3>
            <ul className="space-y-2.5 text-sm">
              <li><Link to="/contact" className={linkClass}>Contact Us</Link></li>
              <li><button type="button" onClick={() => setShowHelpCenter(true)} className={linkClass}>Help Center</button></li>
              <li>
                {/* On narrow columns, wrap after the @ rather than mid-word. */}
                <a href={`mailto:${COMPANY.supportEmail}`} className={linkClass}>
                  {COMPANY.supportEmail.split('@')[0]}@<wbr />{COMPANY.supportEmail.split('@')[1]}
                </a>
              </li>
              <li><a href={COMPANY.phoneHref} className={linkClass}>{COMPANY.phone}</a></li>
              <li><InstallAppButton className="inline-flex items-center gap-1.5 font-semibold text-brand transition duration-200 hover:text-white" /></li>
            </ul>
          </div>
        </div>

        {/* Newsletter */}
        <div className="mt-12 flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-white/[0.04] px-5 py-5 sm:px-6">
          <div>
            <p className="text-[15px] font-semibold text-white">Join our newsletter</p>
            <p className="mt-1 text-[13px] text-[#8b8e95]">The latest financial news and insights, by email.</p>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:min-w-[380px] sm:flex-1 sm:justify-end md:max-w-[460px]">
            <label htmlFor="footer-newsletter-email" className="sr-only">Email address for newsletter</label>
            <input
              id="footer-newsletter-email"
              type="email"
              placeholder="Your email address"
              className="min-h-[44px] min-w-0 flex-1 basis-[200px] rounded-full border border-white/15 bg-black/20 px-4 text-sm text-white placeholder:text-[#8b8e95] transition focus:border-brand-fill focus:outline-none focus:ring-4 focus:ring-brand/20"
              value={newsletterEmail}
              onChange={(e) => setNewsletterEmail(e.target.value)}
              aria-label="Email address for newsletter subscription"
            />
            <button
              type="button"
              onClick={handleNewsletterSubscribe}
              disabled={newsletterLoading}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-full bg-brand-fill px-5 text-sm font-semibold text-white transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              {newsletterLoading ? 'Subscribing...' : 'Subscribe'}
            </button>
          </div>
          {newsletterMessage && (
            <p role="status" className={`w-full text-xs ${newsletterIsError ? 'text-red-400' : 'text-brand'}`}>
              {newsletterMessage}
            </p>
          )}
        </div>

        {/* Middle: faint line, copyright + risk warning, theme button */}
        <div className="mt-10 h-px bg-white/10" />
        <div className="flex items-start justify-between gap-6 pt-6">
          <div className="max-w-4xl space-y-2 text-xs leading-relaxed text-[#8b8e95]">
            <p>
              © {new Date().getFullYear()} {COMPANY.legalName}. All rights reserved. LLP ID: {COMPANY.llpId} · GSTIN: {COMPANY.gstin} · {companyAddress}
            </p>
            <p>
              Risk warning: trading and investing in securities and derivatives carry market risk, and you can lose some or all of your money. Past performance does not guarantee future returns. Xtin Capital is not registered with SEBI, and nothing on this site is investment advice.
            </p>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="grid h-11 w-11 flex-none place-items-center rounded-full border border-white/15 bg-white/[0.05] text-white transition duration-200 hover:border-brand-fill hover:text-brand"
          >
            {isDark ? <Sun className="h-5 w-5" aria-hidden="true" /> : <Moon className="h-5 w-5" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {/* Bottom: the huge watermark name, drawn once when it scrolls into view */}
      <FooterWordmark />

      {/* Help Center Modal */}
      {showHelpCenter && (
        <div className="fixed inset-0 bg-black/60 dark:bg-slate-950/85 flex items-center justify-center z-50 p-4 brand-on-dark">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto border border-transparent border-t-4 border-t-brand-fill shadow-2xl dark:border-slate-700">
            <div className="p-6 border-b border-gray-200 dark:border-slate-700 flex justify-between items-center">
              <h2 className="text-2xl font-bold text-gray-900 dark:text-slate-100">Help Center</h2>
              <button 
                className="text-gray-500 hover:text-gray-700 dark:text-slate-400 dark:hover:text-slate-200 text-2xl"
                onClick={() => setShowHelpCenter(false)}
              >
                ×
              </button>
            </div>
            <div className="p-6">
              <p className="text-gray-600 dark:text-slate-400 mb-6">
                Need assistance? Choose how you'd like to contact us:
              </p>
              
              <div className="grid md:grid-cols-2 gap-6">
                {/* Email Option */}
                <div className="border border-brand-line dark:border-brand-line rounded-2xl p-6 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-brand/10 transition bg-brand-soft">
                  <div className="flex items-center justify-center w-12 h-12 bg-brand-fill rounded-full mb-4">
                    <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                    </svg>
                  </div>
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-slate-100 mb-2">Email Us</h3>
                  <p className="text-gray-600 dark:text-slate-400 text-sm mb-4">
                    Send us an email and we'll respond within 24 hours
                  </p>
                  <a 
                    href={`mailto:${COMPANY.supportEmail}`}
                    className="inline-flex items-center text-brand hover:text-brand font-semibold"
                  >
                    {COMPANY.supportEmail}
                    <svg className="w-4 h-4 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </a>
                </div>

                {/* Phone Option (Green theme to match brand) */}
                <div className="border border-brand-line dark:border-brand-line rounded-2xl p-6 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-brand/10 transition bg-brand-soft">
                  <div className="flex items-center justify-center w-12 h-12 bg-brand-fill rounded-full mb-4">
                    <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                    </svg>
                  </div>
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-slate-100 mb-2">Call Us</h3>
                  <p className="text-gray-600 dark:text-slate-400 text-sm mb-4">
                    Speak with our support team {COMPANY.supportHours}
                  </p>
                  <div className="flex flex-col gap-2">
                    <a 
                      href={COMPANY.phoneHref}
                      className="inline-flex items-center text-brand hover:text-brand font-semibold"
                    >
                      {COMPANY.phone}
                      <svg className="w-4 h-4 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </a>
                    <a 
                      href="tel:+61481878963"
                      className="inline-flex items-center text-brand hover:text-brand font-semibold"
                    >
                      +61 481 878 963
                      <svg className="w-4 h-4 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </a>
                  </div>
                </div>
              </div>

              {/* Contact Form */}
              <div className="mt-8 border-t border-gray-200 dark:border-slate-700 pt-6">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-slate-100 mb-4">Or Send Us a Message</h3>
                
                {submitStatus === 'success' && (
                  <div className="mb-4 p-4 bg-brand-soft border border-brand-line rounded-lg flex items-center gap-2 text-brand">
                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                    </svg>
                    Message sent successfully! We'll get back to you soon.
                  </div>
                )}
                
                {submitStatus === 'error' && (
                  <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg flex items-center gap-2 text-red-800">
                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                    </svg>
                    {errorMessage}
                  </div>
                )}
                
                <form onSubmit={handleSubmit} className="space-y-4">
                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">Name *</label>
                      <input 
                        type="text" 
                        name="name"
                        value={formData.name}
                        onChange={handleInputChange}
                        required 
                        className="w-full border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-brand"
                        placeholder="Your name"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">Email *</label>
                      <input 
                        type="email" 
                        name="email"
                        value={formData.email}
                        onChange={handleInputChange}
                        required 
                        className="w-full border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-brand"
                        placeholder="your.email@example.com"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">Phone Number</label>
                    <input 
                      type="tel" 
                      name="phone"
                      value={formData.phone}
                      onChange={handleInputChange}
                      className="w-full border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-brand"
                      placeholder="+91 98765 43210"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">Subject *</label>
                    <input 
                      type="text" 
                      name="subject"
                      value={formData.subject}
                      onChange={handleInputChange}
                      required 
                      className="w-full border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-brand"
                      placeholder="How can we help?"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">Message *</label>
                    <textarea 
                      rows={4} 
                      name="message"
                      value={formData.message}
                      onChange={handleInputChange}
                      required 
                      className="w-full border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-brand"
                      placeholder="Tell us more about your inquiry..."
                    ></textarea>
                  </div>
                  <button 
                    type="submit" 
                    disabled={isSubmitting}
                    className="w-full bg-brand-fill hover:bg-brand-hover text-white font-semibold py-3 px-6 rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isSubmitting ? 'Sending...' : 'Send Message'}
                  </button>
                </form>
              </div>
            </div>
          </div>
        </div>
      )}
    </footer>
  );
};

export default Footer;
