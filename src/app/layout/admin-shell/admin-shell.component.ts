import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { SupabaseService } from '../../services/supabase.service';

@Component({
  selector: 'app-admin-shell',
  standalone: true,
  imports: [CommonModule, RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './admin-shell.component.html',
  styleUrl: './admin-shell.component.scss',
})
export class AdminShellComponent {
  user;
  isSuperAdmin;

  constructor(
    private supabase: SupabaseService,
    private router: Router
  ) {
    this.user = this.supabase.user;
    this.isSuperAdmin = this.supabase.isSuperAdmin;
  }

  async logout() {
    await this.supabase.signOut().catch(() => undefined);
    this.router.navigate(['/login']);
  }
}
