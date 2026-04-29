# MagniKart - E-commerce Web Application

## Description
MagniKart is a full-stack e-commerce web application designed for online shopping. It allows users to browse products, manage wishlists, place orders, and track their purchases. Admins can manage products, view orders, and handle user data through a dedicated dashboard.

## Motive
The project was built to demonstrate full-stack development skills, including user authentication, real-time features, and database management. It aims to provide a practical example of building a scalable e-commerce platform using modern web technologies.

## Technologies Used
- **Backend**: Node.js with Express.js framework
- **Frontend**: EJS templating engine, CSS for styling
- **Database**: MongoDB
- **Other**: JavaScript, HTML, Session management, Real-time updates (using Socket.io or similar)

## Database Schema
The application uses MongoDB with the following main collections:

### User
- `_id`: ObjectId
- `name`: String
- `email`: String (unique)
- `password`: String (hashed)
- `role`: String (e.g., 'user', 'admin')
- `createdAt`: Date

### Product
- `_id`: ObjectId
- `name`: String
- `description`: String
- `price`: Number
- `category`: String
- `image`: String (URL or path)
- `stock`: Number
- `createdAt`: Date

### Order
- `_id`: ObjectId
- `userId`: ObjectId (reference to User)
- `products`: Array of { productId: ObjectId, quantity: Number, price: Number }
- `totalAmount`: Number
- `status`: String (e.g., 'pending', 'shipped', 'delivered')
- `createdAt`: Date

### Log
- `_id`: ObjectId
- `message`: String
- `level`: String (e.g., 'info', 'error')
- `timestamp`: Date

## Installation
1. Clone the repository: `git clone https://github.com/Krishna8125-tech/MagniKart.git`
2. Install dependencies: `npm install`
3. Set up MongoDB and update connection in `config/db.js`
4. Run the app: `npm start`

## Usage
- Visit the homepage to browse products.
- Register/Login to access cart and orders.
- Admins can access `/admin` for management features.

## Contributing
Feel free to fork and contribute. Pull requests are welcome.

## License
This project is open-source. See LICENSE for details.