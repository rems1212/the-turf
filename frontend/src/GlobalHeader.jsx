import { useEffect, useState } from 'react';
import logo from './data/Logo.png';
import { normalizePath } from './config/routes';

export const navItems = [
  { label: 'Home', href: '/' },
  { label: 'About Us', href: '/about' },
  { label: 'Upcoming Tournaments', href: '/tournaments' },
  { label: 'Book Your Turf', href: '/book-your-turf' },
];

const headerNavItems = [
  { label: 'Home', href: '/' },
  { label: 'Tournaments', href: '/tournaments' },
  { label: 'Turfs', href: '/turfs' },
  { label: 'Players', href: '/players' },
  { label: 'About', href: '/about' },
];

function GlobalHeader() {
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  useEffect(() => {
    if (!isMenuOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setIsMenuOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isMenuOpen]);

  const navigate = (href) => {
    setIsMenuOpen(false);
    if (href === '/' && normalizePath() === '/') {
      document.querySelector('#top')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    if (href === '/turfs') {
      window.location.href = `${import.meta.env.BASE_URL}book-your-turf`;
      return;
    }
    window.location.href = `${import.meta.env.BASE_URL}${href.replace(/^\//, '')}`;
  };

  const currentPath = normalizePath();

  const openLogin = () => {
    setIsMenuOpen(false);
    window.dispatchEvent(new Event('clift:open-login-modal'));
  };
  const openRegistration = () => {
    setIsMenuOpen(false);
    window.dispatchEvent(new Event('clift:open-registration-modal'));
  };

  const isCurrent = (href) => (
    href === '/'
      ? currentPath === '/'
      : href === '/tournaments'
        ? currentPath.startsWith('/tournaments')
        : href === '/turfs'
          ? currentPath === '/turfs' || currentPath.startsWith('/book-your-turf')
          : href === '/players'
            ? currentPath.startsWith('/players')
            : currentPath === href
  );

  return (
    <header className={`topbar ${isMenuOpen ? 'menu-open' : ''}`}>
      <nav className="navbar container">
        <button type="button" className="brand-wrap" onClick={() => navigate('/')} aria-label="Go to home page">
          <img className="brand-logo" src={logo} alt="CLIFT" />
        </button>

        <div id="primary-navigation" className={`nav-links ${isMenuOpen ? 'open' : ''}`}>
          {headerNavItems.map((item) => (
            <button key={item.label} type="button" className={`nav-link ${isCurrent(item.href) ? 'current' : ''}`} onClick={() => navigate(item.href)}>
              {item.label}
            </button>
          ))}
          <div className="mobile-menu-actions">
            <button type="button" className="nav-login" onClick={openLogin}>Login</button>
            <button type="button" className="nav-register" onClick={openRegistration}>Register</button>
          </div>
        </div>

        <div className="nav-actions">
          <button type="button" className="nav-login" onClick={openLogin}>Login</button>
          <button type="button" className="nav-register" onClick={openRegistration}>Register</button>
        </div>

        <button type="button" className="mobile-menu-toggle" aria-label="Toggle navigation menu" aria-expanded={isMenuOpen} aria-controls="primary-navigation" onClick={() => setIsMenuOpen((open) => !open)}>
          <span /><span /><span />
        </button>
      </nav>
      {isMenuOpen && <button type="button" className="mobile-nav-backdrop" aria-label="Close navigation menu" onClick={() => setIsMenuOpen(false)} />}
    </header>
  );
}

export default GlobalHeader;