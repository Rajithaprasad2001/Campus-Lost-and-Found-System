import { Link, NavLink, useNavigate } from 'react-router-dom';
import { LogOut, Menu, ShieldCheck, X, Home, LayoutDashboard, UserCircle2, ChevronDown, PlusCircle, LockKeyhole, ClipboardCheck, Archive } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useAuth } from '../context/AuthContext';

export function Brand() {
  return <Link to="/" className="brand uni-brand"><span className="brand-mark"><ShieldCheck size={20}/></span><span className="uni-brand-copy"><strong>UniTrace</strong><small>CAMPUS LOST &amp; FOUND</small></span></Link>;
}

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const nav = <>
    <NavLink end to="/" onClick={() => setMenu(false)}><Home size={15}/> Home</NavLink>
    <NavLink to={user ? '/reports/new' : '/login'} onClick={() => setMenu(false)}><PlusCircle size={15}/> Report Item</NavLink>
    <NavLink to={user ? '/reports' : '/login'} onClick={() => setMenu(false)}><LayoutDashboard size={15}/> My Reports</NavLink>
    {user?.role === 'USER' && <NavLink to="/claims" onClick={() => setMenu(false)}><ClipboardCheck size={15}/> My Claims</NavLink>}
    {user?.role === 'ADMIN' && <>
      <NavLink to="/admin" onClick={() => setMenu(false)}><ShieldCheck size={15}/> Security Office</NavLink>
      <NavLink to="/admin/claims" onClick={() => setMenu(false)}><ClipboardCheck size={15}/> Claims Queue</NavLink>
      <NavLink to="/admin/items" onClick={() => setMenu(false)}><Archive size={15}/> Found Items</NavLink>
    </>}
  </>;

  return <div className="site uni-site">
    <header className="site-header uni-header">
      <div className="shell header-inner">
        <Brand/>
        <nav className="main-nav uni-nav">{nav}</nav>
        <div className="header-actions uni-header-actions">
          <Link to={user ? '/reports/new' : '/login'} className="uni-header-report"><PlusCircle size={14}/> Report Item</Link>
          {user ? <>
            <Link to="/profile" className="uni-user"><span className="uni-avatar">{user.fullName.slice(0, 2).toUpperCase()}</span><span><strong>{user.fullName}</strong><small>{user.role === 'ADMIN' ? 'CAMPUS SECURITY' : 'STUDENT ACCOUNT'}</small></span><ChevronDown size={13}/></Link>
            <button className="icon-button" title="Log out" aria-label="Log out" onClick={() => void logout().then(() => navigate('/'))}><LogOut size={17}/></button>
          </> : <Link className="uni-user" to="/login"><span className="uni-avatar"><UserCircle2 size={19}/></span><span><strong>Student / Officer</strong><small>LOGIN TO CONTINUE</small></span><ChevronDown size={13}/></Link>}
        </div>
        <button className="hamburger" aria-label="Toggle menu" onClick={() => setMenu(!menu)}>{menu ? <X/> : <Menu/>}</button>
      </div>
      {menu && <div className="mobile-nav">{nav}{user ? <button onClick={() => void logout().then(() => navigate('/'))}>Log out</button> : <><Link to="/login">Log in</Link><Link to="/register">Register</Link></>}</div>}
    </header>
    <main>{children}</main>
    <footer className="site-footer uni-footer">
      <div className="shell uni-footer-grid">
        <div><Brand/><p>Campus Lost &amp; Found Repository. Built to help university communities report, review and safely reunite property.</p><span className="uni-footer-pill">● SPRINT 2 CLAIM WORKFLOW</span></div>
        <div><h4>Navigation</h4><Link to="/">Home</Link><Link to={user ? '/reports/new' : '/login'}>Submit a Report</Link><Link to={user ? '/reports' : '/login'}>My Reports</Link>{user?.role === 'USER' && <Link to="/claims">My Claims</Link>}</div>
        <div><h4>Campus Security</h4><p>Reports are moderated before publication. Ownership claims are reviewed against private identifying details by authorized officers.</p>{user?.role === 'ADMIN' && <Link to="/admin/claims">Open claims queue</Link>}</div>
        <div><h4>Project Information</h4><p>University software engineering project</p><p>React · Express · PostgreSQL</p><p>Collection details are released only to the approved claimant.</p></div>
      </div>
      <div className="shell uni-footer-bottom"><span>© 2026 UniTrace · Campus Lost &amp; Found</span><span><LockKeyhole size={13}/> Secure report and claim verification</span></div>
    </footer>
  </div>;
}

export function Banner({ children, tone = 'info' }: { children: ReactNode; tone?: 'error' | 'info' | 'success' }) {
  return <div className={`banner banner-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export function PageHeading({ eyebrow, title, subtitle }: { eyebrow: string; title: string; subtitle?: string }) {
  return <div className="page-heading"><div className="eyebrow">{eyebrow}</div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>;
}

export function Badge({ status }: { status: string }) {
  return <span className={`status status-${status.toLowerCase().replace(/_/g, '-')}`}>{status.replace(/_/g, ' ').toLowerCase()}</span>;
}
