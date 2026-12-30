# Changelog

All notable changes to this project will be documented in this file.

The format is inspired by **Keep a Changelog**, and this project follows **Semantic Versioning**.

## [2.1.0] - October 2026

### Added

#### Frontend
- Dedicated **Loan Risk & Overdue** page (`/loan-risk`) with:
  - 4 interactive KPI metric cards (`Current`, `Overdue`, `At Risk`, `Total Overdue Amount`)
  - Filter toolbar with live search, place/route selector, loan type selector, and status tabs
  - Dual desktop table and mobile card layout displaying collections over time (**Today**, **7 Days**, **30 Days**), payment gaps, and status
  - One-click customer profile drawer integration
- Category Profit cards on **Business Summary** page (`/business-summary`) displaying:
  - Overall Portfolio Realized Summary (Disbursed, Collected, Net Realized Profit)
  - Category-level breakdown for DL (Daily Loan) and Furniture loans with recovery progress bars
- Comprehensive Tamil (`ta`) and English (`en`) translations for all new risk and profit components

#### Backend
- Dedicated `GET /transactions/loan-risk` endpoint in `backend/routes/transactions.py` with:
  - Daily lending risk classification (Current: 0–1 day gap, Overdue: 2–7 days gap, At Risk: 8+ days gap or Never Paid)
  - Payment recency aggregations (`paid_today`, `paid_last_7d`, `paid_last_30d`)
  - Capital-at-risk and overdue installment calculations
  - Multi-criteria filtering by status, place, loan type, and search term

---

## [1.0.0] - July 2026

### Added

#### Frontend

- React + Vite frontend
- Responsive user interface
- Dashboard
- Customer Management
- Customer Profile
- Add Customer
- Expense Management
- Business Summary
- History Module
- Reusable UI components
- Service-based API integration

#### Backend

- FastAPI REST API
- Customer management endpoints
- Transaction management
- Expense management
- Dashboard APIs
- Business Summary APIs
- History APIs
- Pydantic request validation
- Centralized business logic

#### Database

- Supabase PostgreSQL integration
- Customer records
- Transaction records
- Expense records
- Cashbook management

#### Business Features

- Loan lifecycle management
- Payment collection
- Outstanding balance tracking
- Automatic cashbook updates
- Profit calculation
- Business summary generation
- Financial history tracking

#### Documentation

- Project Overview
- Backend Architecture
- Backend Audit
- Frontend Architecture
- Frontend Audit
- System Map
- Business Logic
- API Documentation
- Deployment Guide
- Technical Debt
- Product Roadmap
- Repository README

---

### Improved

- Modular frontend architecture
- Modular backend architecture
- Separation of concerns
- Responsive layouts
- Reusable React components
- Service-oriented API communication
- Backend-owned financial calculations
- Maintainable project structure

---

### Security

- Environment variable configuration
- Backend request validation
- Controlled database access
- Separation of frontend and backend responsibilities

---

### Deployment

- Backend deployment using Render
- Frontend deployment using Netlify
- Supabase managed database
- Production deployment documentation

---

### Notes

Version **1.0.0** represents the initial production release of VEL Finance.

This release establishes the core platform, including customer management, loan tracking, payment collection, expense management, cashbook functionality, business reporting, responsive user interface, and comprehensive technical documentation.

---

## Upcoming

### Version 1.1 (Planned)

- Authentication
- Authorization
- Structured logging
- Automated testing
- Accessibility improvements
- API security enhancements

### Version 1.2 (Planned)

- Global search
- Advanced filtering
- Dark mode
- Loading skeletons
- Enhanced notifications
- User experience improvements

### Version 2.0 (Vision)

- Multi-user support
- Role-based access control
- Branch management
- Customer statements
- EMI schedules
- Audit logs
- Reporting & analytics