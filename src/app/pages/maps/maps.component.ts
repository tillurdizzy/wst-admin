import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { NgxExtendedPdfViewerModule } from 'ngx-extended-pdf-viewer';

interface MapItem {
  id: 'units' | 'hotwater' | 'cameras' | 'parking';
  label: string;
  icon: string;
  src: string;
  description: string;
}

@Component({
  selector: 'app-maps',
  standalone: true,
  imports: [CommonModule, ButtonModule, NgxExtendedPdfViewerModule],
  templateUrl: './maps.component.html',
  styleUrl: './maps.component.scss',
})
export class MapsComponent {
  maps: MapItem[] = [
    {
      id: 'units',
      label: 'Units Map',
      icon: 'pi-home',
      src: '/maps-units.pdf',
      description: 'Building layout and unit numbers across the property',
    },
    {
      id: 'hotwater',
      label: 'Hot Water',
      icon: 'pi-bolt',
      src: '/maps-hot-water.pdf',
      description: 'Boiler, hot-water lines, and shutoff locations',
    },
    {
      id: 'cameras',
      label: 'Security Cameras',
      icon: 'pi-video',
      src: '/maps-security-cameras.pdf',
      description: 'Exterior camera positions and coverage zones',
    },
    {
      id: 'parking',
      label: 'Parking Spaces',
      icon: 'pi-car',
      src: '/parking-space-map.pdf',
      description: 'Carport and overflow parking space layout across the property',
    },
  ];

  activeMap: MapItem = this.maps[0];
  zoom: string | number = 'page-fit';
  currentZoomPercent = 100;

  selectMap(map: MapItem) {
    if (this.activeMap.id === map.id) return;
    this.activeMap = map;
    this.zoom = 'page-fit';
  }

  onZoomChange(factor: number) {
    if (Number.isFinite(factor) && factor > 0) {
      this.currentZoomPercent = Math.round(factor * 100);
    }
  }

  zoomIn() {
    const next = Math.min(500, Math.round(this.currentZoomPercent / 25) * 25 + 25);
    this.zoom = `${next}%`;
  }

  zoomOut() {
    const next = Math.max(25, Math.round(this.currentZoomPercent / 25) * 25 - 25);
    this.zoom = `${next}%`;
  }

  fitPage() {
    this.zoom = 'page-fit';
  }

  fitWidth() {
    this.zoom = 'page-width';
  }

  openInNewTab() {
    window.open(this.activeMap.src, '_blank', 'noopener');
  }
}
